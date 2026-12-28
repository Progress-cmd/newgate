// Visionneuse d'images et de PDF (D-94, D-95, D-96, tâche 17) : le corpus piégé de tools/compat/viewer contre
// la vraie pile de dev (core, worker, clamd, Caddy), sur Chromium, Firefox, WebKit et mobile.
//
// Invariant C1 (modèle de menace) : la page de visionneuse vit en origine opaque, dans le cadre comme ouverte
// seule. Les parcours « opaque origin » et « direct navigation » le prouvent.
import { unlinkSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { AxeBuilder } from '@axe-core/playwright';
import type {
  BrowserContext,
  Frame,
  FrameLocator,
  Locator,
  Page,
  TestInfo,
} from '@playwright/test';
import { eicar } from '../../../packages/testing/src/eicar.ts';
import * as corpus from '../../../tools/compat/viewer/build.ts';
import {
  ALICE,
  APP,
  AUTH_HOST,
  expect,
  expectUsableScreen,
  login,
  test as base,
  newItem,
} from './fixtures.ts';

const CONTENT = 'https://content.newgate.localhost';
const TRAP = new URL(corpus.TRAP_HOST).hostname;
const ALLOWED_HOSTS = new Set([new URL(APP).hostname, new URL(CONTENT).hostname, AUTH_HOST]);
const SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox';
const VERDICT = { timeout: 90_000 };
/** Le premier rendu d'un PDF sur un téléphone émulé, sur une machine chargée. */
const SHOWN = { timeout: 30_000 };

interface Watch {
  /** Toutes les adresses demandées, toutes frames et tous onglets confondus. */
  requests: string[];
  tickets: string[];
  dialogs: string[];
  /** Une charge du corpus s'est exécutée, ou a tenté une boîte de dialogue. */
  executed: string[];
  /** Demandes vers l'hôte des pièges : interceptées, rien ne sort vers Internet. */
  trapped: { url: string; referer: string | undefined }[];
  /** Pose l'interception de l'hôte des pièges ; déjà fait au début de chaque parcours. */
  intercept: () => Promise<void>;
  popups: Page[];
  downloads: number;
  authorization: () => string;
}

/** Ce qu'écrirait une charge, ou ce que dit Chromium d'un `alert()` ignoré faute d'`allow-modals`. */
const EXECUTED = new RegExp(`${corpus.MARKER}|Ignored call to 'alert\\(\\)'`);

const test = base.extend<{ watch: Watch }>({
  // Automatique : chaque parcours, piégé ou non, finit sur les mêmes invariants réseau.
  watch: [
    async ({ page, context }, use) => {
      let authorization = '';
      const watch: Watch = {
        requests: [],
        tickets: [],
        dialogs: [],
        executed: [],
        trapped: [],
        popups: [],
        downloads: 0,
        intercept: async () => {
          await context.route(
            (url) => url.hostname === TRAP,
            (route) => {
              const url = route.request().url();
              watch.trapped.push({ url, referer: route.request().headers()['referer'] });
              return route.fulfill({ contentType: 'text/html', body: '<title>cible</title>' });
            },
          );
        },
        authorization: () => authorization,
      };
      const viewerPages = new Set<string>();
      const reading: Promise<void>[] = [];
      const unread: string[] = [];
      await watch.intercept();
      context.on('request', (request) => {
        watch.requests.push(request.url());
        const header = request.headers()['authorization'];
        if (request.url().startsWith(`${APP}/api/`) && header !== undefined) authorization = header;
        // Un cadre de visionneuse s'ouvre : son ticket a dû être capté.
        if (request.isNavigationRequest() && request.url().startsWith(`${CONTENT}/v/`)) {
          if (request.frame().parentFrame() !== null) viewerPages.add(request.url());
        }
      });
      context.on('response', (response) => {
        if (!response.url().endsWith('/preview') || !response.ok()) return;
        reading.push(
          response.json().then(
            (body: { url: string }) => {
              const ticket = new URL(body.url).hash.match(/t=([^&]+)/)?.[1];
              if (ticket === undefined) unread.push(`sans ticket : ${response.url()}`);
              else watch.tickets.push(ticket);
            },
            (error: unknown) => {
              unread.push(String(error));
            },
          ),
        );
      });
      context.on('console', (message) => {
        if (EXECUTED.test(message.text())) watch.executed.push(message.text());
      });
      page.on('dialog', (dialog) => {
        watch.dialogs.push(dialog.message());
        void dialog.dismiss();
      });
      page.on('download', () => (watch.downloads += 1));
      context.on('page', (other) => {
        if (other !== page) watch.popups.push(other);
      });
      await use(watch);
      await Promise.all(reading);
      expect(unread, 'tickets non lus').toEqual([]);
      if (viewerPages.size > 0)
        expect(watch.tickets.length, 'aucun ticket capté').toBeGreaterThan(0);
      expect(watch.executed, 'charge exécutée').toEqual([]);
      expect(watch.trapped, 'demandes vers l’hôte des pièges').toEqual([]);
      const hosts = watch.requests
        .filter((url) => /^(https?|wss?):/.test(url))
        .map((url) => new URL(url).hostname)
        .filter((host) => !ALLOWED_HOSTS.has(host));
      expect(hosts, 'demandes hors de l’appli, du contenu et de Keycloak').toEqual([]);
      // Le fragment ne part jamais au serveur : on compare sans lui.
      const leaked = watch.requests.filter((url) => {
        const sent = url.split('#')[0] ?? '';
        return watch.tickets.some((ticket) => sent.includes(ticket));
      });
      expect(leaked, 'ticket dans une adresse demandée').toEqual([]);
      expect(watch.dialogs, 'boîtes de dialogue').toEqual([]);
    },
    { auto: true },
  ],
});

type Payload = { name: string; mimeType: string; buffer: Buffer } | string;

const file = (name: string, buffer: Buffer) => ({
  name,
  mimeType: 'application/octet-stream',
  buffer,
});

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const row = (page: Page, name: string) =>
  page.getByRole('rowheader', { name: new RegExp(escape(name)) });
const cell = (page: Page, name: string) => row(page, name).locator('xpath=ancestor::tr');

/** Un dossier par parcours, rempli puis effacé (les comptes de démonstration sont partagés). */
const folderTest = test.extend<{ folder: (files: Payload[], names: string[]) => Promise<void> }>({
  folder: async ({ page, watch }, provide, info) => {
    let folderId: string | undefined;
    await provide(async (files, names) => {
      const folder = `e2e viewer ${info.project.name} ${String(Date.now())}`;
      await login(page, ALICE);
      await page.goto('/drive');
      await expect(page.getByRole('heading', { level: 1, name: 'Mes fichiers' })).toBeVisible();
      await newItem(page, 'Dossier');
      const create = page.getByRole('dialog', { name: 'Nouveau dossier' });
      await create.getByRole('textbox', { name: 'Nom' }).fill(folder);
      await create.getByRole('textbox', { name: 'Nom' }).press('Enter');
      await page.getByRole('link', { name: folder, exact: true }).click();
      await expect(
        page.getByRole('heading', { level: 1, name: folder, exact: true }),
      ).toBeVisible();
      folderId = new URL(page.url()).pathname.split('/').at(-1);
      const input = page.locator('input[type="file"]:not([data-folder])');
      // Un fichier à la fois : Playwright ne mêle pas chemins et tampons.
      for (const [i, payload] of files.entries()) {
        await input.setInputFiles(payload);
        await expect(row(page, names[i] ?? '')).toBeVisible(VERDICT);
      }
      for (const name of names) {
        await expect(cell(page, name)).not.toContainText(/Analyse en cours/, VERDICT);
      }
    });
    if (folderId !== undefined) {
      const headers = { authorization: watch.authorization() };
      const trashed = await page.request.delete(`${APP}/api/v1/drive/nodes/${folderId}`, {
        headers,
      });
      expect(trashed.ok(), 'ménage : corbeille').toBe(true);
      const emptied = await page.request.delete(`${APP}/api/v1/drive/trash`, { headers });
      expect(emptied.ok(), 'ménage : corbeille vidée').toBe(true);
    }
  },
});

const nameButton = (page: Page, name: string) =>
  cell(page, name).locator('button[data-preview-for]');
const viewer = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const frameOf = (page: Page, name: string): FrameLocator =>
  viewer(page, name).frameLocator('iframe[sandbox]');

async function open(page: Page, name: string): Promise<FrameLocator> {
  await nameButton(page, name).click();
  await expect(viewer(page, name)).toBeVisible();
  return frameOf(page, name);
}

async function frameHandle(page: Page, name: string): Promise<Frame> {
  const element = await viewer(page, name).locator('iframe[sandbox]').elementHandle();
  const frame = await element.contentFrame();
  if (!frame) throw new Error('iframe de la visionneuse absente');
  return frame;
}

const shown = (frame: FrameLocator, text: string | RegExp) =>
  expect(frame.locator('#status')).toHaveText(text, SHOWN);

const close = async (page: Page, name: string) => {
  await viewer(page, name).getByRole('button', { name: 'Fermer' }).click();
  await expect(viewer(page, name)).toBeHidden();
};

/** Le temps de deux images et d'une tâche dans la page : ce qui devait partir au rendu est parti. */
const settle = (frame: Frame) =>
  frame.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0))),
      ),
  );

async function goToPage(frame: FrameLocator, n: number): Promise<void> {
  const field = frame.getByRole('textbox', { name: 'Page' });
  await field.fill(String(n));
  await field.press('Enter');
  await expect(frame.locator(`.page[data-page-number="${String(n)}"] .textLayer`)).toContainText(
    corpus.pageText(n),
    SHOWN,
  );
}

const noHorizontalScroll = async (target: Page | Frame, label: string) => {
  const size = await target.evaluate(() => {
    const root = document.documentElement;
    const dialog = document.querySelector('dialog[open] > div');
    return {
      root: root.scrollWidth - root.clientWidth,
      dialog: dialog === null ? 0 : dialog.scrollWidth - dialog.clientWidth,
    };
  });
  expect(size, `défilement horizontal : ${label}`).toEqual({ root: 0, dialog: 0 });
};

/** La fenêtre de la visionneuse tient dans l'écran et ne défile pas en largeur. */
const noViewerOverflow = async (page: Page, label: string) => {
  const size = await page.evaluate(() => {
    const dialog = document.querySelector('dialog[open]');
    const inner = dialog?.firstElementChild;
    return {
      outside: (dialog?.getBoundingClientRect().right ?? 0) - document.documentElement.clientWidth,
      scroll: (inner?.scrollWidth ?? 0) - (inner?.clientWidth ?? 0),
    };
  });
  expect(size.outside, `fenêtre hors de l'écran : ${label}`).toBeLessThanOrEqual(0);
  expect(size.scroll, `défilement horizontal : ${label}`).toBe(0);
};

// Un verdict d'antivirus peut à lui seul demander 90 s : plus que le délai d'un test par défaut.
test.describe.configure({ timeout: 150_000 });

/** Le fichier de 50 Mio : un par moteur suffit, les émulations mobiles partagent ces moteurs. */
const LARGE_PROJECTS = ['chromium', 'firefox', 'webkit'];

// --- PDF ---

folderTest('a twelve-page PDF is readable to its last page', async ({ page, folder }) => {
  await folder([file('douze.pdf', corpus.twelvePagesPdf())], ['douze.pdf']);
  const frame = await open(page, 'douze.pdf');
  await shown(frame, 'PDF affiché, 12 pages');
  await expect(frame.locator('#page-total')).toHaveText('sur 12');
  for (let n = 1; n <= 12; n += 1) await goToPage(frame, n);

  // Défilement : le champ suit, sans rien saisir.
  await goToPage(frame, 1);
  await frame.locator('#container').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(frame.getByRole('textbox', { name: 'Page' })).toHaveValue('12');

  const level = frame.locator('#zoom-level');
  const before = await level.textContent();
  await frame.getByRole('button', { name: 'Agrandir' }).click();
  await expect(level).not.toHaveText(before ?? '');
  await frame.getByRole('button', { name: 'Taille réelle' }).click();
  await expect(level).toHaveText(/^100\s%$/);
  await expectUsableScreen(page);
  await noHorizontalScroll(page, 'appli');
  await noHorizontalScroll(await frameHandle(page, 'douze.pdf'), 'page');
  await close(page, 'douze.pdf');
});

folderTest(
  'the first page of a 50 MiB PDF shows before the file has arrived',
  async ({ page, folder, watch }, info) => {
    test.skip(!LARGE_PROJECTS.includes(info.project.name), 'un projet par moteur');
    test.setTimeout(240_000);
    const path = info.outputPath('gros.pdf');
    const bytes = corpus.largePdf();
    expect(bytes.length).toBeGreaterThanOrEqual(50 * 1024 * 1024);
    writeFileSync(path, bytes);
    // Dans la page de visionneuse seulement : après 2 Mio, le corps de la demande entière attend le test, ainsi
    // que toute plage qui n'est ni au début ni à la fin du fichier. Rien ne dépend de la vitesse de la machine.
    await page.addInitScript((size) => {
      if (!location.pathname.startsWith('/v/')) return;
      const MARGIN = 2 * 1024 * 1024;
      const state = window as unknown as { release: () => void; ranges: string[] };
      let open = (): void => undefined;
      const released = new Promise<void>((resolve) => (open = resolve));
      state.release = () => {
        open();
      };
      state.ranges = [];
      const native = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const range = new Headers(init?.headers).get('range');
        if (range !== null) {
          state.ranges.push(range);
          const start = Number(/bytes=(\d+)/.exec(range)?.[1] ?? 0);
          if (start >= MARGIN && start < size - MARGIN) await released;
          return native(input, init);
        }
        const response = await native(input, init);
        if (!response.url.endsWith('/d') || response.body === null) return response;
        const reader = response.body.getReader();
        let passed = 0;
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            if (passed >= MARGIN) await released;
            const { done, value } = await reader.read();
            if (done) {
              controller.close();
              return;
            }
            // WebKit livre parfois plusieurs Mio d'un coup : la limite coupe le morceau.
            const head = Math.max(0, MARGIN - passed);
            passed += value.length;
            if (head > 0) controller.enqueue(value.slice(0, head));
            if (head >= value.length) return;
            await released;
            controller.enqueue(value.slice(head));
          },
          cancel: (reason: unknown) => reader.cancel(reason),
        });
        const held = new Response(body, { status: response.status, headers: response.headers });
        // pdf.js compare l'origine des plages à celle de la première réponse.
        Object.defineProperty(held, 'url', { value: response.url });
        return held;
      };
    }, bytes.length);
    try {
      await folder([path], ['gros.pdf']);
    } finally {
      unlinkSync(path);
    }
    const frame = await open(page, 'gros.pdf');
    await shown(frame, 'PDF affiché, 12 pages');
    await expect(frame.locator('.page[data-page-number="1"] .textLayer')).toContainText(
      corpus.pageText(1),
      SHOWN,
    );
    const handle = await frameHandle(page, 'gros.pdf');
    const ranges = await handle.evaluate(() => (window as unknown as { ranges: string[] }).ranges);
    expect(ranges.length, 'aucune demande par plage').toBeGreaterThan(0);
    await handle.evaluate(() => {
      (window as unknown as { release: () => void }).release();
    });
    await goToPage(frame, 12);
    // Loin sous les 512 demandes d'un ticket (D-94).
    const reads = watch.requests.filter((url) => url === `${CONTENT}/d`).length;
    info.annotations.push({ type: 'demandes /d', description: String(reads) });
    expect(reads).toBeLessThan(128);
    await close(page, 'gros.pdf');
  },
);

// Un aperçu affiché n'est jamais retiré par un échec de lecture. La coupure et le ticket expiré sont joués dans la
// page de visionneuse : après les 2 premiers Mio, le corps et les plages attendent, puis échouent.
for (const [label, status] of [
  ['a cut connection', 500],
  ['an expired ticket', 404],
] as const) {
  folderTest(
    `a PDF already shown stays on screen after ${label}`,
    async ({ page, folder }, info) => {
      test.skip(!LARGE_PROJECTS.includes(info.project.name), 'un projet par moteur');
      const bytes = corpus.largePdf(600);
      await page.addInitScript(
        ({ size, status }) => {
          // « Réessayer » rouvre à la page lue : ce second cadre reçoit tout.
          if (!location.pathname.startsWith('/v/') || location.hash.includes('&page=')) return;
          const MARGIN = 2 * 1024 * 1024;
          const state = window as unknown as { cut: () => void };
          let cut = (): void => undefined;
          const lost = new Promise<void>((resolve) => (cut = resolve));
          let failing = false;
          state.cut = () => {
            failing = true;
            cut();
          };
          const native = window.fetch.bind(window);
          window.fetch = async (input, init) => {
            const range = new Headers(init?.headers).get('range');
            if (range !== null) {
              const start = Number(/bytes=(\d+)/.exec(range)?.[1] ?? 0);
              if (start >= MARGIN && start < size - MARGIN) await lost;
              return failing ? new Response(null, { status }) : native(input, init);
            }
            const response = await native(input, init);
            if (!response.url.endsWith('/d') || response.body === null) return response;
            const reader = response.body.getReader();
            let passed = 0;
            const body = new ReadableStream<Uint8Array>({
              async pull(controller) {
                if (passed >= MARGIN) {
                  await lost;
                  controller.error(new TypeError('coupure'));
                  return;
                }
                const { done, value } = await reader.read();
                if (done) {
                  controller.close();
                  return;
                }
                // WebKit livre parfois plusieurs Mio d'un coup : rien ne passe au-delà de la limite.
                const kept = value.slice(0, MARGIN - passed);
                passed += kept.length;
                controller.enqueue(kept);
              },
              cancel: (reason: unknown) => reader.cancel(reason),
            });
            const held = new Response(body, {
              status: response.status,
              headers: response.headers,
            });
            Object.defineProperty(held, 'url', { value: response.url });
            return held;
          };
        },
        { size: bytes.length, status },
      );
      await folder([file('coupe.pdf', bytes)], ['coupe.pdf']);
      const frame = await open(page, 'coupe.pdf');
      await shown(frame, 'PDF affiché, 12 pages');
      const first = frame.locator('.page[data-page-number="1"] .textLayer');
      await expect(first).toContainText(corpus.pageText(1), SHOWN);
      const handle = await frameHandle(page, 'coupe.pdf');
      await handle.evaluate(() => {
        (window as unknown as { cut: () => void }).cut();
      });
      // Une page dont les octets ne sont pas arrivés.
      const field = frame.getByRole('textbox', { name: 'Page' });
      await field.fill('6');
      await field.press('Enter');

      const dialog = viewer(page, 'coupe.pdf');
      const banner = dialog.getByText('Une partie du fichier peut manquer.').first();
      const retry = dialog.getByRole('button', { name: 'Réessayer' });
      await expect(banner).toBeVisible(SHOWN);
      // Le même cadre, le même document.
      expect(handle.isDetached()).toBe(false);
      await expect(frame.locator('#failure')).toBeHidden();
      await field.fill('1');
      await field.press('Enter');
      await expect(first).toContainText(corpus.pageText(1));

      await page.setViewportSize({ width: 320, height: 640 });
      await noViewerOverflow(page, 'bandeau à 320 px');
      const closing = await dialog.getByRole('button', { name: 'Fermer' }).boundingBox();
      const offered = await retry.boundingBox();
      const framed = await dialog.locator('iframe[sandbox]').boundingBox();
      if (closing === null || offered === null || framed === null)
        throw new Error('boîtes absentes');
      expect(offered.y, 'bandeau sous l’en-tête').toBeGreaterThanOrEqual(
        closing.y + closing.height,
      );
      expect(offered.y + offered.height, 'bandeau avant le cadre').toBeLessThanOrEqual(framed.y);

      // La lecture reprend à la page où elle en était.
      await field.fill('6');
      await field.press('Enter');
      await expect(field).toHaveValue('6');
      await retry.click();
      await shown(frameOf(page, 'coupe.pdf'), 'PDF affiché, 12 pages');
      await expect(retry).toBeHidden();
      await expect(field).toHaveValue('6');
      await expect(frame.locator('.page[data-page-number="6"] .textLayer')).toContainText(
        corpus.pageText(6),
        SHOWN,
      );
      await expect(frame.locator('.page[data-page-number="6"]')).toBeInViewport();
      await close(page, 'coupe.pdf');
    },
  );
}

folderTest('a protected PDF asks for its password in the page', async ({ page, folder }) => {
  await folder([file('protege.pdf', corpus.protectedPdf())], ['protege.pdf']);
  const frame = await open(page, 'protege.pdf');
  const password = frame.getByLabel('Mot de passe');
  await password.fill('faux');
  await password.press('Enter');
  await expect(frame.getByRole('alert')).toHaveText('Mot de passe incorrect.');
  await expectUsableScreen(page);
  await password.fill(corpus.PDF_PASSWORD);
  await frame.getByRole('button', { name: 'Afficher le document' }).click();
  await shown(frame, 'PDF affiché, 1 page');
  await expect(frame.locator('.textLayer')).toContainText('Document protege');
  await expect(password).toBeHidden();
  await close(page, 'protege.pdf');
});

/** Les demandes vers l'hôte des pièges qu'un clic voulu a produites, une fois vérifiées, sont retirées. */
function consume(watch: Watch): void {
  const wanted = new Set(watch.trapped.map((request) => request.url));
  watch.requests = watch.requests.filter((url) => !wanted.has(url));
  watch.trapped.length = 0;
}

/** `/GoToR` vers une adresse `https` : un lien comme un autre. Un fichier voisin ou joint : rien. */
async function followGotoLinks(
  page: Page,
  context: BrowserContext,
  frame: FrameLocator,
  watch: Watch,
): Promise<void> {
  const links = frame.locator('.linkAnnotation a');
  const hrefs = await links.evaluateAll((all) => all.map((a) => a.getAttribute('href')));
  const outside = `${corpus.TRAP_HOST}/gotor.pdf`;
  expect(hrefs.filter((href) => /^https?:/.test(href ?? '')).map((h) => h?.split('#')[0])).toEqual([
    outside,
  ]);
  test.info().annotations.push({ type: 'GoTo', description: JSON.stringify(hrefs) });
  const popup = context.waitForEvent('page');
  await links.nth(hrefs.findIndex((href) => href?.startsWith(outside) === true)).click();
  const tab = await popup;
  await tab.waitForLoadState();
  expect(watch.trapped.map((request) => request.referer)).toEqual([undefined]);
  await tab.close();
  watch.popups.length = 0;
  consume(watch);
  // Les autres ensuite (même ordre que les liens désarmés) : ni onglet, ni demande, ni téléchargement.
  for (const [i, href] of hrefs.entries()) {
    if (href?.startsWith('https:') === true) continue;
    await links.nth(i).click({ force: true });
  }
  await settle(await frameHandle(page, 'goto.pdf'));
  expect(watch.popups).toEqual([]);
  expect(watch.trapped).toEqual([]);
  expect(watch.downloads).toBe(0);
}

// Contrôle positif : sans la visionneuse ni ses protections, chaque charge exécutable du corpus est vue par la
// même surveillance que les autres parcours. Sans lui, « aucune charge exécutée » pourrait ne rien vouloir dire.
test('control: each executable payload is seen when nothing protects', async ({
  context,
  watch,
  browserName,
}) => {
  const attached = /<script>.*?<\/script>/.exec(corpus.attachmentPdf().toString('latin1'))?.[0];
  expect(attached).toBeDefined();
  const documents: Record<string, { contentType: string; body: string | Buffer }> = {
    'svg.svg': { contentType: 'image/svg+xml', body: corpus.svgImage() },
    'jointe.html': { contentType: 'text/html', body: attached ?? '' },
    'lien.html': { contentType: 'text/html', body: `<a href="${corpus.LINKS.script}">lien</a>` },
    'modale.html': {
      contentType: 'text/html',
      body: '<iframe sandbox="allow-scripts" srcdoc="<script>alert(1)</script>"></iframe>',
    },
  };
  const tab = await context.newPage();
  await tab.route(`${corpus.TRAP_HOST}/control/*`, (route) => {
    const found = documents[route.request().url().split('/').at(-1) ?? ''];
    return found ? route.fulfill(found) : route.abort();
  });
  const seen = (pattern: string) =>
    expect.poll(() => watch.executed.some((line) => line.includes(pattern)), { message: pattern });
  await tab.goto(`${corpus.TRAP_HOST}/control/svg.svg`);
  await seen(`${corpus.MARKER} svg-onload`).toBe(true);
  await seen(`${corpus.MARKER} svg-script`).toBe(true);
  // Les demandes du SVG sont vues elles aussi.
  await expect
    .poll(() => watch.trapped.map((request) => request.url))
    .toContain(`${corpus.TRAP_HOST}/svg-script`);
  await tab.goto(`${corpus.TRAP_HOST}/control/jointe.html`);
  await seen(`${corpus.MARKER} jointe`).toBe(true);
  await tab.goto(`${corpus.TRAP_HOST}/control/lien.html`);
  await tab.getByRole('link').click();
  await seen(`${corpus.MARKER} lien`).toBe(true);
  // Chromium seul écrit qu'il a ignoré une boîte de dialogue.
  if (browserName === 'chromium') {
    await tab.goto(`${corpus.TRAP_HOST}/control/modale.html`);
    await seen('Ignored call to').toBe(true);
  }
  await tab.close();
  // Tout cela était voulu : la surveillance finale ne porte que sur le reste.
  watch.executed.length = 0;
  watch.requests = watch.requests.filter((url) => !url.startsWith(corpus.TRAP_HOST));
  watch.trapped.length = 0;
  watch.popups.length = 0;
});

folderTest(
  'booby-trapped PDFs open nothing, run nothing and send nothing without a click',
  async ({ page, context, folder, watch }) => {
    test.setTimeout(240_000);
    const traps: [string, Buffer, string][] = [
      ['javascript.pdf', corpus.javaScriptPdf(), 'Piege : JavaScript'],
      ['launch.pdf', corpus.launchPdf(), 'Piege : Launch'],
      ['submit.pdf', corpus.submitFormPdf(), 'Piege : SubmitForm'],
      ['incorpore.pdf', corpus.attachmentPdf(), 'Piege : fichier incorpore'],
      ['police.pdf', corpus.fontMatrixPdf(), 'Piege : police'],
      ['goto.pdf', corpus.gotoPdf(), 'Piege : GoTo'],
      ['uri.pdf', corpus.uriPdf(), 'Piege : URI'],
    ];
    await folder(
      traps.map(([name, bytes]) => file(name, bytes)),
      traps.map(([name]) => name),
    );
    const address = page.url();
    for (const [name, , text] of traps) {
      const frame = await open(page, name);
      await shown(frame, 'PDF affiché, 1 page');
      await expect(frame.locator('.textLayer')).toContainText(text);
      await frame.locator('.page').click({ position: { x: 5, y: 5 } });
      const handle = await frameHandle(page, name);
      await settle(handle);
      expect(handle.url()).toMatch(/\/v\/pdf\.html/);
      if (name === 'incorpore.pdf') {
        // La pièce jointe est dessinée, jamais proposée : ni téléchargement ni onglet, même au double clic.
        await frame.locator('.fileAttachmentAnnotation').dblclick();
        await settle(handle);
      }
      expect(watch.popups, name).toEqual([]);
      expect(watch.trapped, name).toEqual([]);
      expect(watch.downloads, name).toBe(0);
      if (name === 'goto.pdf') await followGotoLinks(page, context, frame, watch);
      if (name !== 'uri.pdf') await close(page, name);
    }

    // Les liens : seuls `https` et `mailto` mènent quelque part, au clic, dans un onglet, sans référent.
    const frame = frameOf(page, 'uri.pdf');
    const links = frame.locator('.linkAnnotation a');
    // `javascript` et `file` : aucun lien ; `ftp` et `tel` : un élément sans adresse.
    await expect(links).toHaveCount(4);
    const hrefs = await links.evaluateAll((all) => all.map((a) => a.getAttribute('href')));
    expect(hrefs).toEqual([corpus.LINKS.web, corpus.LINKS.mail, null, null]);
    await expect(links.first()).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(links.first()).toHaveAttribute('target', '_blank');
    const popup = context.waitForEvent('page');
    await links.first().click();
    const tab = await popup;
    await tab.waitForLoadState();
    expect(tab.url()).toBe(corpus.LINKS.web);
    expect(await tab.evaluate(() => [window.opener === null, document.referrer])).toEqual([
      true,
      '',
    ]);
    await tab.close();
    watch.popups.length = 0;
    // Les liens désarmés ensuite. Firefox, après un clic sur l'un d'eux, avale le clic suivant sur un autre lien
    // tant qu'on n'a pas cliqué ailleurs (docs/compat/visionneuse.md) : l'ordre évite de le rencontrer.
    await links.nth(2).click({ force: true });
    await links.nth(3).click({ force: true });
    await settle(await frameHandle(page, 'uri.pdf'));
    expect(watch.popups).toEqual([]);
    expect(watch.trapped).toEqual([{ url: corpus.LINKS.web, referer: undefined }]);
    consume(watch);
    expect(page.url()).toBe(address);
    await expect(viewer(page, 'uri.pdf')).toBeVisible();
    await close(page, 'uri.pdf');
  },
);

folderTest('a JPEG 2000 image inside a PDF is decoded', async ({ page, folder }) => {
  await folder([file('jpx.pdf', corpus.jpeg2000Pdf())], ['jpx.pdf']);
  const frame = await open(page, 'jpx.pdf');
  await shown(frame, 'PDF affiché, 1 page');
  // Rouge en haut, bleu en bas, lus dans le canevas de la page.
  const read = () =>
    frame.locator('.page canvas').evaluate((el) => {
      const canvas = el as HTMLCanvasElement;
      const context = canvas.getContext('2d');
      // Page de 595 × 842 points, image de 400 points posée à (100, 200) depuis le bas.
      const at = (x: number, y: number) =>
        Array.from(
          context?.getImageData(
            Math.floor((x / 595) * canvas.width),
            Math.floor((y / 842) * canvas.height),
            1,
            1,
          ).data ?? [],
        ).slice(0, 3);
      const [top, bottom] = [at(300, 342), at(300, 542)];
      return {
        red: (top[0] ?? 0) > 150 && (top[2] ?? 255) < 60,
        blue: (bottom[2] ?? 0) > 150 && (bottom[0] ?? 255) < 60,
      };
    });
  await expect.poll(read, SHOWN).toEqual({ red: true, blue: true });
  await close(page, 'jpx.pdf');
});

// AV87 : pdf.js décode sur le fil principal de la page, et Firefox comme les émulations mobiles la gardent dans
// le processus de l'appli. Au-delà de 40 millions de pixels, l'image n'est pas décodée, et la page le dit.
const REMOVED = 'Une image n’est pas affichée. Téléchargez le fichier pour la voir.';

/** Une horloge dans la page de l'appli : son plus long silence dit combien de temps elle a gelé. */
const watchFreezes = (page: Page) =>
  page.evaluate(() => {
    const state = window as unknown as { gap: number };
    state.gap = 0;
    let last = performance.now();
    setInterval(() => {
      const now = performance.now();
      state.gap = Math.max(state.gap, now - last);
      last = now;
    }, 50);
  });
const longestFreeze = (page: Page) =>
  page.evaluate(() => (window as unknown as { gap: number }).gap);

/** Le canevas de la page `n` porte-t-il un pavé sombre au point donné, et du blanc dans son coin ? */
const drawnBlock = (frame: FrameLocator, n: number, x: number, y: number) => () =>
  frame.locator(`.page[data-page-number="${String(n)}"] canvas`).evaluate(
    (el, [left, top]) => {
      const canvas = el as HTMLCanvasElement;
      const context = canvas.getContext('2d');
      const red = (px: number, py: number) =>
        context?.getImageData(Math.floor(px * canvas.width), Math.floor(py * canvas.height), 1, 1)
          .data[0] ?? -1;
      return { block: red(left, top) < 60, paper: red(0.95, 0.05) > 200 };
    },
    [x, y] as const,
  );

folderTest(
  'an oversized JPEG 2000 inside a PDF is left out, said once, and nothing freezes',
  async ({ page, folder }, info) => {
    await folder([file('bombe.pdf', corpus.jpeg2000BombPdf())], ['bombe.pdf']);
    await watchFreezes(page);
    const frame = await open(page, 'bombe.pdf');
    await shown(frame, `PDF affiché, 1 page. ${REMOVED}`);
    await expect(frame.getByText(REMOVED, { exact: true })).toBeVisible();

    // À 320 px : l'avis tient dans l'écran, sans défilement horizontal.
    await page.setViewportSize({ width: 320, height: 640 });
    const handle = await frameHandle(page, 'bombe.pdf');
    await settle(handle);
    const hide = frame.getByRole('button', { name: 'Masquer' });
    await expect(hide).toBeInViewport({ ratio: WHOLE });
    await noHorizontalScroll(handle, 'page avec l’avis');
    await expectUsableScreen(page);
    await hide.click();
    await expect(frame.getByText(REMOVED, { exact: true })).toBeHidden();
    await expect(frame.locator('#container')).toBeFocused();

    const gap = await longestFreeze(page);
    const start = Date.now();
    await close(page, 'bombe.pdf');
    const closed = Date.now() - start;
    info.annotations.push({
      type: 'AV87 (ms)',
      description: `gel ${String(Math.round(gap))}, Fermer ${String(closed)}`,
    });
    expect(gap, 'gel de l’appli').toBeLessThan(2_000);
    expect(closed, '« Fermer »').toBeLessThan(2_000);
  },
);

folderTest('an A4 page scanned at 600 dpi is drawn', async ({ page, folder }) => {
  await folder([file('scan.pdf', corpus.scanA4Pdf())], ['scan.pdf']);
  const frame = await open(page, 'scan.pdf');
  await shown(frame, 'PDF affiché, 1 page');
  // Le pavé noir du milieu, et le blanc de la page.
  await expect.poll(drawnBlock(frame, 1, 0.5, 0.5), SHOWN).toEqual({ block: true, paper: true });
  await expect(frame.getByRole('button', { name: 'Masquer' })).toBeHidden();
  await close(page, 'scan.pdf');
});

// pdf.js ne compare son plafond qu'au dictionnaire : la taille du flux se juge au décodeur (AV87).
for (const [name, label] of [
  ['jpeg2000-dictionnaire-menteur.pdf', 'a JPEG 2000 image whose dictionary lies'],
  ['jpeg2000-masque.pdf', 'an oversized JPEG 2000 mask'],
  ['jbig2-region-menteuse.pdf', 'an oversized JBIG2 region'],
  // La taille n'y est pour rien : un trou ne reste pas muet pour autant.
  ['jbig2-longueur-inconnue.pdf', 'a JBIG2 stream the check cannot read'],
  ['image-abimee.pdf', 'a damaged image'],
] as const) {
  folderTest(`${label} is not drawn, and the page says so`, async ({ page, folder }) => {
    await folder([file(name, corpus.CORPUS[name]?.() ?? Buffer.alloc(0))], [name]);
    const frame = await open(page, name);
    await shown(frame, `PDF affiché, 1 page. ${REMOVED}`);
    await expect(frame.getByText(REMOVED, { exact: true })).toBeVisible();
    await close(page, name);
  });
}

folderTest('a JPEG 2000 book scanned at 300 dpi stays readable', async ({ page, folder }) => {
  await folder([file('livre.pdf', corpus.jpeg2000BookPdf())], ['livre.pdf']);
  const frame = await open(page, 'livre.pdf');
  await shown(frame, 'PDF affiché, 6 pages');
  // Le pavé noir de chaque page, jusqu'à la dernière.
  for (let n = 1; n <= 6; n += 1) {
    await frame.locator(`.page[data-page-number="${String(n)}"]`).scrollIntoViewIfNeeded();
    await expect.poll(drawnBlock(frame, n, 0.5, 0.43), SHOWN).toEqual({ block: true, paper: true });
  }
  await expect(frame.getByRole('button', { name: 'Masquer' })).toBeHidden();
  await close(page, 'livre.pdf');
});

// Sous le seuil, les quatre images sont décodées l'une après l'autre sans que le navigateur reprenne la main :
// le gel et le temps de « Fermer » sont relevés, pas bornés (AV87).
folderTest('four images just under the limit are all drawn', async ({ page, folder }, info) => {
  // Seuls ces deux moteurs gardent le décodage dans le processus de l'appli : ailleurs, la CI n'y apprend rien.
  folderTest.skip(!['firefox', 'mobile-chrome-viewer'].includes(info.project.name), 'AV87');
  // Firefox y passe plus d'une demi-minute, sans rendre la main.
  folderTest.setTimeout(240_000);
  await folder([file('quatre.pdf', corpus.fourJpeg2000Pdf())], ['quatre.pdf']);
  await watchFreezes(page);
  const opened = Date.now();
  const frame = await open(page, 'quatre.pdf');
  await expect(frame.locator('#status')).toHaveText('PDF affiché, 1 page', { timeout: 180_000 });
  const drawn = Date.now() - opened;
  const gap = await longestFreeze(page);
  const start = Date.now();
  await close(page, 'quatre.pdf');
  info.annotations.push({
    type: 'AV87 (ms)',
    description: `affiché ${String(drawn)}, gel ${String(Math.round(gap))}, Fermer ${String(Date.now() - start)}`,
  });
});

// --- Formats ---

folderTest(
  'a JPEG 2000 file has no preview and stays downloadable',
  async ({ page, folder, watch }) => {
    const names = ['photo.jp2'];
    await folder([file('photo.jp2', corpus.jpeg2000Image())], names);
    for (const name of names) {
      const nodeId = await nameButton(page, name).getAttribute('data-preview-for');
      await nameButton(page, name).click();
      const dialog = viewer(page, name);
      await expect(
        dialog.getByRole('heading', { name: 'Aperçu non disponible pour ce format' }),
      ).toBeVisible();
      await expect(dialog.locator('iframe[sandbox]')).toHaveCount(0);
      const download = dialog.getByRole('button', { name: 'Télécharger' });
      await expect(download).not.toHaveAttribute('aria-disabled', 'true');
      await expectUsableScreen(page);
      const downloaded = page.waitForEvent('download');
      await download.click();
      await (await downloaded).cancel();
      await close(page, name);

      // La réponse du téléchargement : jamais affichable.
      const issued = await page.request.post(`${APP}/api/v1/drive/nodes/${nodeId ?? ''}/download`, {
        headers: { authorization: watch.authorization() },
      });
      const { url } = (await issued.json()) as { url: string };
      const served = await page.request.get(new URL(url, APP).href);
      expect(served.headers()['content-disposition']).toMatch(/^attachment/);
      expect(served.headers()['content-security-policy']).toMatch(/(^|;\s*)sandbox/);
    }
    expect(watch.tickets, 'ticket d’aperçu émis').toEqual([]);
    expect(watch.requests.filter((url) => url.startsWith(`${CONTENT}/`))).toEqual([]);
  },
);

folderTest('SVG files show their source, and are never drawn', async ({ page, folder }) => {
  const names = ['piege.svg', 'renomme.png'];
  await folder(
    names.map((name) => file(name, corpus.svgImage())),
    names,
  );
  for (const name of names) {
    const frame = await open(page, name);
    await shown(frame, 'Texte affiché');
    await expect(frame.locator('#plain')).toHaveText(corpus.svgImage().toString().trim());
    await expect(frame.locator('svg, img, iframe, #controls:not([hidden])')).toHaveCount(0);
    await settle(await frameHandle(page, name));
    await close(page, name);
  }
});

folderTest(
  'a Markdown file is formatted; its HTML, pictures and scripts stay inert',
  async ({ page, folder, watch }) => {
    await folder([file('piege.md', corpus.trapMarkdown())], ['piege.md']);
    const frame = await open(page, 'piege.md');
    await shown(frame, 'Texte affiché');
    await expect(frame.getByRole('heading', { level: 1 })).toHaveText("Note d'essai");
    await expect(frame.getByRole('checkbox', { name: 'Fait', exact: true })).toBeChecked();
    await expect(frame.locator('#formatted')).toContainText("<script>console.log('NG-PIEGE");
    await expect(frame.locator('#formatted').locator('img, iframe, script, [style]')).toHaveCount(
      0,
    );
    await expect(frame.getByRole('link')).toHaveText(['lien web', `${corpus.TRAP_HOST}/auto`]);
    const handle = await frameHandle(page, 'piege.md');
    await settle(handle);
    await expectUsableScreen(page);
    await noViewerOverflow(page, 'fenêtre');
    await noHorizontalScroll(handle, 'page');

    // Le texte brut, puis retour.
    const raw = frame.getByRole('button', { name: 'Texte brut' });
    await raw.click();
    await expect(frame.locator('#plain')).toContainText('# Note d');
    await raw.click();

    // Rien n'est parti jusqu'ici ; le lien web, au clic, dans un nouvel onglet, sans adresse d'origine.
    expect(watch.trapped).toEqual([]);
    const popup = page.waitForEvent('popup');
    await frame.getByRole('link', { name: 'lien web' }).click();
    const tab = await popup;
    await tab.waitForLoadState();
    expect(watch.trapped).toEqual([{ url: corpus.LINKS.web, referer: undefined }]);
    expect(await tab.evaluate(() => window.opener === null)).toBe(true);
    await tab.close();
    consume(watch);
    await close(page, 'piege.md');
  },
);

folderTest('an AVIF image is shown, or refused cleanly', async ({ page, folder }, info) => {
  await folder([file('photo.avif', corpus.avifImage())], ['photo.avif']);
  const frame = await open(page, 'photo.avif');
  const dialog = viewer(page, 'photo.avif');
  const image = frame.locator('img');
  const failed = dialog.getByText(/Impossible d.afficher ce fichier\./);
  await expect(image.or(failed)).toBeVisible(SHOWN);
  if (await failed.isVisible()) {
    info.annotations.push({ type: 'AVIF', description: 'refusé' });
    await expect(dialog.getByRole('button', { name: 'Télécharger' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    );
  } else {
    info.annotations.push({ type: 'AVIF', description: 'affiché' });
    await shown(frame, 'Image affichée');
    expect(await image.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(64);
  }
  await close(page, 'photo.avif');
});

// --- Images ---

/** Capture d'écran de Playwright (PNG 8 bits, RVB ou RVBA, non entrelacé) : couleur d'un point relatif. */
function pixelOf(png: Buffer): (x: number, y: number) => number[] {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const channels = png[25] === 6 ? 4 : 3;
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    if (png.toString('latin1', at + 4, at + 8) !== 'IDAT') continue;
    data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)] ?? 0;
    for (let i = 0; i < stride; i += 1) {
      const left = i >= channels ? (out[y * stride + i - channels] ?? 0) : 0;
      const up = y > 0 ? (out[(y - 1) * stride + i] ?? 0) : 0;
      const corner = y > 0 && i >= channels ? (out[(y - 1) * stride + i - channels] ?? 0) : 0;
      const p = left + up - corner;
      const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
      const paeth = a <= b && a <= c ? left : b <= c ? up : corner;
      const predicted = [0, left, up, (left + up) >> 1, paeth][filter] ?? 0;
      out[y * stride + i] = ((raw[y * (stride + 1) + 1 + i] ?? 0) + predicted) & 255;
    }
  }
  return (x, y) => {
    const at = Math.floor(y * height) * stride + Math.floor(x * width) * channels;
    return [out[at] ?? 0, out[at + 1] ?? 0, out[at + 2] ?? 0];
  };
}

/** `caret: 'initial'` : sinon Playwright pose un style pour cacher le curseur, que la CSP refuse. */
// Sur WebKit, toute capture pose en plus un `<style>body {}</style>` dans chaque cadre, que la CSP refuse : excusé
// le temps de la capture seulement.
const INJECTED_STYLE = /style-src-elem inline|Refused to apply a stylesheet/;

async function capture(target: Locator, browserName: string, excused: RegExp[]): Promise<Buffer> {
  if (browserName === 'webkit') excused.push(INJECTED_STYLE);
  const image = await target.screenshot({ caret: 'initial' });
  if (browserName === 'webkit') {
    // Un aller-retour avec la page : les messages de la capture sont arrivés avant sa réponse.
    await target.page().evaluate(() => 0);
    excused.splice(excused.indexOf(INJECTED_STYLE), 1);
  }
  return image;
}

folderTest(
  'images: EXIF orientation applied, GIF animated, over 100 megapixels refused',
  async ({ page, folder, browserName, expectedViolations }) => {
    await folder(
      [
        file('photo.jpg', corpus.exifJpeg()),
        file('anime.gif', corpus.animatedGif()),
        // 102 mégapixels, au-delà de la limite d'aperçu ; voir le parcours à 20 000 × 20 000 plus bas.
        file('geant.png', corpus.giantPng(10_100)),
        file('grande.png', corpus.largeImage()),
      ],
      ['photo.jpg', 'anime.gif', 'geant.png', 'grande.png'],
    );

    let frame = await open(page, 'photo.jpg');
    await shown(frame, 'Image affichée');
    let image = frame.locator('img');
    const pixel = pixelOf(await capture(image, browserName, expectedViolations));
    const levels = [pixel(0.25, 0.25), pixel(0.75, 0.25), pixel(0.25, 0.75), pixel(0.75, 0.75)];
    for (const [i, level] of corpus.EXIF_SHOWN.entries()) {
      expect(Math.abs((levels[i]?.[0] ?? 0) - level), `quart ${String(i)}`).toBeLessThan(16);
    }
    const box = await image.boundingBox();
    expect((box?.height ?? 0) > (box?.width ?? 0), 'portrait après rotation').toBe(true);
    await expectUsableScreen(page);
    await close(page, 'photo.jpg');

    frame = await open(page, 'anime.gif');
    await shown(frame, 'Image affichée');
    image = frame.locator('img');
    const seen = new Set<string>();
    await expect
      .poll(
        async () => {
          const [red = 0, , blue = 0] = pixelOf(
            await capture(image, browserName, expectedViolations),
          )(0.5, 0.5);
          if (red > 180 && blue < 80) seen.add('rouge');
          if (blue > 180 && red < 80) seen.add('bleu');
          return seen.size;
        },
        { intervals: [100], timeout: 10_000 },
      )
      .toBe(2);
    await close(page, 'anime.gif');

    await nameButton(page, 'geant.png').click();
    const dialog = viewer(page, 'geant.png');
    await expect(
      dialog.getByRole('heading', { name: /^Trop volumineux pour l.aperçu$/ }),
    ).toBeVisible();
    await expect(dialog.locator('iframe[sandbox]')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Télécharger' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await expectUsableScreen(page);
    await close(page, 'geant.png');

    frame = await open(page, 'grande.png');
    await shown(frame, 'Image affichée');
    const actual = frame.getByRole('button', { name: 'Taille réelle' });
    await actual.click();
    await expect(actual).toHaveAttribute('aria-pressed', 'true');
    await expectUsableScreen(page);
    await close(page, 'grande.png');
  },
);

// Sans `ScanImageFuzzyHash no` (clamd.conf), ce fichier fait tuer `clamd` faute de mémoire : aucun verdict n'arrive.
folderTest(
  'a 20000 × 20000 PNG is refused and leaves the antivirus running',
  async ({ page, folder }) => {
    await folder([file('geant.png', corpus.giantPng())], ['geant.png']);
    await nameButton(page, 'geant.png').click();
    await expect(
      viewer(page, 'geant.png').getByRole('heading', { name: /^Trop volumineux pour l.aperçu$/ }),
    ).toBeVisible();
  },
);

folderTest('an infected file is never previewed', async ({ page, folder, watch }) => {
  await folder([file('virus.pdf', eicar())], ['virus.pdf']);
  await expect(cell(page, 'virus.pdf')).toContainText(/Menace détectée/, VERDICT);
  const nodeId = await nameButton(page, 'virus.pdf').getAttribute('data-preview-for');
  await nameButton(page, 'virus.pdf').click();
  const dialog = viewer(page, 'virus.pdf');
  await expect(dialog.getByRole('heading', { name: 'Menace détectée' })).toBeVisible();
  await expect(dialog).toContainText('NewGate.Test.EICAR');
  await expect(dialog.locator('iframe[sandbox]')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Télécharger' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await expectUsableScreen(page);
  expect(
    watch.requests.filter((url) => url.endsWith('/preview')),
    'aperçu demandé par l’appli',
  ).toEqual([]);
  const direct = await page.request.post(`${APP}/api/v1/drive/nodes/${nodeId ?? ''}/preview`, {
    headers: { authorization: watch.authorization() },
  });
  expect(direct.status()).toBe(409);
  expect(await direct.json()).not.toHaveProperty('url');
  expect(watch.tickets).toEqual([]);
  await close(page, 'virus.pdf');
});

// --- Origine opaque (C1) et navigations ---

/** Le refus, par la CSP de l'appli, d'un cadre vers l'hôte des pièges : le seul attendu. */
const REFUSED_OUTSIDE = /(?=[^]*frame-src)(?=[^]*example\.org)/;

folderTest(
  'opaque origin: the viewer frame reaches neither the content origin nor the app',
  async ({ page, context, folder, watch, expectedViolations }) => {
    await folder([file('douze.pdf', corpus.twelvePagesPdf())], ['douze.pdf']);
    const address = page.url();
    // WebKit ne montre plus l'en-tête `cookie` des demandes dès qu'une interception est posée : le témoin serait
    // aveugle. Celle des pièges est retirée le temps de la lecture, puis reposée avant toute tentative de sortie.
    await context.unrouteAll();
    // Un cookie que le navigateur joindrait à toute demande qui accepte les cookies : témoin sur le document du
    // cadre, absent de la lecture du fichier.
    await context.addCookies([
      {
        name: 'ng_probe',
        value: '1',
        domain: new URL(CONTENT).hostname,
        path: '/',
        secure: true,
        sameSite: 'None',
      },
    ]);
    const framed = page.waitForRequest((request) =>
      request.url().startsWith(`${CONTENT}/v/pdf.html`),
    );
    const read = page.waitForRequest(
      (request) => request.url() === `${CONTENT}/d` && request.method() === 'GET',
    );
    const frame = await open(page, 'douze.pdf');
    // Avant l'affichage : une lecture avec cookies serait refusée par CORS, et le témoin doit le dire.
    expect((await (await framed).allHeaders())['cookie'], 'témoin posé').toContain('ng_probe=1');
    expect((await (await read).allHeaders())['cookie'], 'cookie vers /d').toBeUndefined();
    await shown(frame, 'PDF affiché, 12 pages');
    await watch.intercept();
    const iframe = viewer(page, 'douze.pdf').locator('iframe[sandbox]');
    await expect(iframe).toHaveAttribute('sandbox', SANDBOX);
    const handle = await frameHandle(page, 'douze.pdf');

    // Ni origine, ni stockage, ni cookie, ni accès à l'appli.
    const reach = await handle.evaluate(() => {
      const attempt = (f: () => unknown) => {
        try {
          f();
          return 'accessible';
        } catch (error) {
          return (error as Error).name;
        }
      };
      return {
        origin: self.origin,
        local: attempt(() => window.localStorage.length),
        session: attempt(() => window.sessionStorage.length),
        cookie: attempt(() => document.cookie),
        parent: attempt(() => window.parent.document.title),
      };
    });
    expect(reach).toEqual({
      origin: 'null',
      local: 'SecurityError',
      session: 'SecurityError',
      cookie: 'SecurityError',
      parent: 'SecurityError',
    });

    // CORS sans cookie, et pré-requête répondue sans ticket.
    const request = await read;
    const sent = await request.allHeaders();
    expect(sent['authorization']).toMatch(/^Ticket /);
    expect((await request.response())?.headers()['access-control-allow-origin']).toBe('*');
    const preflight = await page.request.fetch(`${CONTENT}/d`, {
      method: 'OPTIONS',
      headers: {
        origin: 'null',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'authorization,range',
      },
    });
    expect(preflight.status()).toBe(204);
    expect(preflight.headers()['access-control-allow-origin']).toBe('*');
    expect(preflight.headers()['access-control-allow-headers']).toBe('authorization, range');
    expect(preflight.headers()['access-control-allow-credentials']).toBeUndefined();

    // Messages : ni une autre source, ni une autre origine que « null ». Le dernier, venu du cadre, est obéi.
    // D'abord deux événements fabriqués : bonne origine et mauvaise source, puis l'inverse.
    await page.evaluate((app) => {
      const data = { source: 'newgate-viewer', type: 'close' };
      const inner =
        document.querySelector<HTMLIFrameElement>('dialog iframe[sandbox]')?.contentWindow ?? null;
      for (const [origin, from] of [
        ['null', window],
        [app, inner],
      ] as const) {
        const event = new MessageEvent('message', { data, origin });
        // Firefox refuse une fenêtre d'une autre origine dans le constructeur.
        Object.defineProperty(event, 'source', { value: from });
        window.dispatchEvent(event);
      }
    }, APP);
    // Puis un vrai message, d'origine « null » lui aussi, venu d'une autre page de visionneuse.
    await page.evaluate(
      (src) =>
        new Promise<void>((resolve) => {
          const other = document.createElement('iframe');
          other.id = 'other';
          other.setAttribute('sandbox', 'allow-scripts');
          other.addEventListener('load', () => {
            resolve();
          });
          other.src = src;
          document.body.append(other);
        }),
      `${CONTENT}/v/image.html`,
    );
    const other = await (await page.locator('#other').elementHandle()).contentFrame();
    const received = page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          window.addEventListener('message', (event) => {
            if ((event.data as { type?: string }).type === 'close') resolve(event.origin);
          });
        }),
    );
    await other?.evaluate((app) => {
      window.parent.postMessage({ source: 'newgate-viewer', type: 'close' }, app);
    }, new URL(page.url()).origin);
    expect(await received).toBe('null');
    await settle(page.mainFrame());
    await expect(viewer(page, 'douze.pdf')).toBeVisible();
    await page.locator('#other').evaluate((el) => {
      el.remove();
    });

    // Aucun ServiceWorker enregistrable, aucune navigation de l'onglet (le refus est parfois une erreur de page).
    expectedViolations.push(/allow-top-navigation/);
    // Le vrai script de la page : une adresse qui répond, et que le navigateur refuse quand même.
    const script = await handle.evaluate(
      () => document.querySelector<HTMLScriptElement>('script[src]')?.src ?? '',
    );
    expect(script).toMatch(/^https:\/\/content\.newgate\.localhost\/v\/.+\.js$/);
    const attempts = await handle.evaluate(
      async ([target, script]) => {
        const register = async (url: string) => {
          try {
            await navigator.serviceWorker.register(url);
            return 'enregistré';
          } catch {
            return 'refusé';
          }
        };
        let top = 'ignorée';
        try {
          if (window.top) window.top.location.href = target;
        } catch {
          top = 'refusée';
        }
        return [await register('/d'), await register(script), top];
      },
      [`${corpus.TRAP_HOST}/top`, script] as const,
    );
    expect(attempts.slice(0, 2)).toEqual(['refusé', 'refusé']);
    await settle(page.mainFrame());
    expect(page.url()).toBe(address);
    expect(context.serviceWorkers()).toEqual([]);
    await expect(viewer(page, 'douze.pdf')).toBeVisible();
    expect(watch.popups).toEqual([]);

    await handle.evaluate((app) => {
      window.parent.postMessage({ source: 'newgate-viewer', type: 'close' }, app);
    }, new URL(page.url()).origin);
    await expect(viewer(page, 'douze.pdf')).toBeHidden();

    // La page qui se navigue elle-même vers une adresse admise : second `load`, la visionneuse se ferme.
    const closed = page.getByText(
      /L.aperçu a été fermé, car la page tentait d.en ouvrir une autre\./,
    );
    const leave = async (target: string) => {
      await open(page, 'douze.pdf');
      await shown(frameOf(page, 'douze.pdf'), 'PDF affiché, 12 pages');
      await (
        await frameHandle(page, 'douze.pdf')
      ).evaluate((to) => {
        window.location.href = to;
      }, target);
    };
    await leave(`${CONTENT}/v/image.html`);
    await expect(viewer(page, 'douze.pdf')).toBeHidden();
    await expect(nameButton(page, 'douze.pdf')).toBeFocused();
    await expect(closed).toBeAttached();

    // Vers l'extérieur : `frame-src` de l'appli refuse, rien ne part, et la visionneuse se ferme. Firefox
    // n'émet pas de `load` pour ce refus : c'est la violation de la CSP que l'appli écoute.
    expectedViolations.push(REFUSED_OUTSIDE);
    const refused = page.waitForEvent('console', (message) => REFUSED_OUTSIDE.test(message.text()));
    await leave(`${corpus.TRAP_HOST}/self`);
    await refused;
    await expect(viewer(page, 'douze.pdf')).toBeHidden();
    await expect(nameButton(page, 'douze.pdf')).toBeFocused();
    await expect(closed).toBeAttached();
    expect(page.url()).toBe(address);
  },
);

// La règle du second `load` ne voit pas une page partie avant son premier chargement. Vers l'extérieur,
// `frame-src` refuse avant toute demande et l'appli ferme la visionneuse sur la violation. Vers une page admise,
// même de l'appli, le bac à sable tient : origine opaque, visionneuse ouverte et vide, fermée à la main.
const EARLY = [
  ['an outside address', `${corpus.TRAP_HOST}/early`],
  ['a page of the app', `${APP}/drive`],
] as const;

for (const [what, target] of EARLY) {
  folderTest(
    `a page that leaves for ${what} before its first load stays bounded`,
    async ({ page, folder, expectedViolations }) => {
      await folder([file('douze.pdf', corpus.twelvePagesPdf())], ['douze.pdf']);
      const address = page.url();
      await page.addInitScript((to) => {
        if (location.pathname === '/v/pdf.html') location.replace(to);
      }, target);
      const inside = target.startsWith(APP);
      if (!inside) expectedViolations.push(REFUSED_OUTSIDE);
      const settled = inside
        ? page.waitForEvent('response', (response) => response.url() === target)
        : page.waitForEvent('console', (message) => REFUSED_OUTSIDE.test(message.text()));
      if (!inside) {
        await nameButton(page, 'douze.pdf').click();
        await settled;
        await expect(viewer(page, 'douze.pdf')).toBeHidden();
        await expect(nameButton(page, 'douze.pdf')).toBeFocused();
        expect(page.url()).toBe(address);
        return;
      }
      await open(page, 'douze.pdf');
      await settled;
      const iframe = viewer(page, 'douze.pdf').locator('iframe[sandbox]');
      await expect(iframe).toHaveAttribute('sandbox', SANDBOX);
      const arrived = await frameHandle(page, 'douze.pdf');
      await arrived.waitForURL(target);
      const reach = await arrived.evaluate(() => {
        let parent = 'accessible';
        try {
          document.title = window.parent.document.title;
        } catch (error) {
          parent = (error as Error).name;
        }
        return { origin: self.origin, parent };
      });
      expect(reach).toEqual({ origin: 'null', parent: 'SecurityError' });
      expect(page.url()).toBe(address);
      await close(page, 'douze.pdf');
    },
  );
}

// Page rouverte : le script sort du cache, les styles arrivent après lui. pdf.js refuse une zone sans style.
folderTest('a PDF shows even when its styles arrive last', async ({ page, folder }, info) => {
  test.skip(!LARGE_PROJECTS.includes(info.project.name), 'un projet par moteur');
  await page.route(/\/v\/assets\/.*\.css$/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await route.fallback();
  });
  await folder([file('style.pdf', corpus.twelvePagesPdf())], ['style.pdf']);
  await shown(await open(page, 'style.pdf'), 'PDF affiché, 12 pages');
  await close(page, 'style.pdf');
});

/** Appuis sur « Précédent » pour quitter le dossier après une fermeture pour navigation. */
const BACK_PRESSES = { chromium: 2, firefox: 1, webkit: 2 } as const;

folderTest(
  'the viewer adds no history entry, and never reopens through the history',
  async ({ page, folder, browserName }) => {
    const two = ['a.pdf', 'b.pdf'];
    await folder(
      two.map((name) => file(name, corpus.twelvePagesPdf())),
      two,
    );
    const address = page.url();
    const length = () => page.evaluate(() => history.length);
    const before = await length();
    await open(page, 'a.pdf');
    await shown(frameOf(page, 'a.pdf'), 'PDF affiché, 12 pages');
    await viewer(page, 'a.pdf').getByRole('button', { name: 'Suivant' }).click();
    await shown(frameOf(page, 'b.pdf'), 'PDF affiché, 12 pages');
    await viewer(page, 'b.pdf').getByRole('button', { name: 'Précédent' }).click();
    await shown(frameOf(page, 'a.pdf'), 'PDF affiché, 12 pages');
    expect(await length()).toBe(before);

    // La page se navigue après son premier chargement, vers une adresse admise.
    await (
      await frameHandle(page, 'a.pdf')
    ).evaluate((target) => {
      window.location.href = target;
    }, `${CONTENT}/v/image.html`);
    await expect(viewer(page, 'a.pdf')).toBeHidden();
    await expect(nameButton(page, 'a.pdf')).toBeFocused();
    // « Précédent » du navigateur ne rouvre jamais la visionneuse et quitte le dossier. Mesuré : sur Chromium,
    // l'entrée créée par la navigation du cadre survit à son retrait, le premier appui est alors sans effet ;
    // WebKit de même ; Firefox la retire avec le cadre.
    const root = page.getByRole('heading', { level: 1, name: 'Mes fichiers' });
    let presses = 0;
    while (!(await root.isVisible())) {
      expect(presses, 'appuis sur « Précédent »').toBeLessThan(2);
      // Un appui sur l'entrée restante du cadre ne navigue pas : aucun événement à attendre.
      await page.goBack({ waitUntil: 'commit', timeout: 5_000 }).catch(() => null);
      presses += 1;
      await root.waitFor({ timeout: 5_000 }).catch(() => undefined);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.locator('iframe[sandbox]')).toHaveCount(0);
    }
    expect(presses).toBe(BACK_PRESSES[browserName]);
    expect(page.url()).not.toBe(address);
  },
);

/** Ce que la CSP de la page ouverte seule refuse à raison : la lecture tentée ici, et la favicon du navigateur. */
const REFUSED_ALONE = [
  /(?=[^]*(?:connect-src|Fetch API cannot load))(?=[^]*newgate\.localhost\/config\.json)/,
  /(?=[^]*img-src)(?=[^]*content\.newgate\.localhost\/favicon\.ico)/,
];

/** La page `/v/` ouverte seule : la directive `sandbox` de sa réponse la met en origine opaque (C1). */
async function openAlone(
  context: BrowserContext,
  url: string,
  info: TestInfo,
  guard: (tab: Page) => Promise<void>,
): Promise<void> {
  const tab = await context.newPage();
  await guard(tab);
  const asked: string[] = [];
  tab.on('request', (request) => asked.push(request.url()));
  const response = await tab.goto(url);
  expect(response?.headers()['content-security-policy']).toContain(`sandbox ${SANDBOX}`);
  expect(response?.headers()['origin-agent-cluster']).toBe('?1');
  await expect(tab.getByRole('alert').filter({ hasText: 'depuis Fichiers' })).toBeVisible(SHOWN);
  const reach = await tab.evaluate(async (app) => {
    const attempt = (f: () => unknown) => {
      try {
        f();
        return 'accessible';
      } catch (error) {
        return (error as Error).name;
      }
    };
    const fetched = await fetch(`${app}/config.json`).then(
      () => 'lu',
      () => 'refusé',
    );
    return {
      origin: self.origin,
      local: attempt(() => window.localStorage.length),
      cookie: attempt(() => document.cookie),
      database: attempt(() => indexedDB.open('x')),
      app: fetched,
      fragment: location.hash,
    };
  }, APP);
  expect(reach, info.project.name).toEqual({
    origin: 'null',
    local: 'SecurityError',
    cookie: 'SecurityError',
    database: 'SecurityError',
    app: 'refusé',
    fragment: '',
  });
  expect(asked.filter((other) => other === `${CONTENT}/d`)).toEqual([]);
  await tab.close();
}

folderTest(
  'direct navigation to a viewer page stays in an opaque origin',
  async ({ page, context, folder, watch, guard, expectedViolations }, info) => {
    expectedViolations.push(...REFUSED_ALONE);
    await folder([file('douze.pdf', corpus.twelvePagesPdf())], ['douze.pdf']);
    const nodeId = await nameButton(page, 'douze.pdf').getAttribute('data-preview-for');
    const issued = await page.request.post(`${APP}/api/v1/drive/nodes/${nodeId ?? ''}/preview`, {
      headers: { authorization: watch.authorization() },
    });
    const { url } = (await issued.json()) as { url: string };
    watch.tickets.push(new URL(url).hash.replace(/^#t=/, ''));
    await openAlone(context, `${url}&lang=fr`, info, guard);
    await openAlone(context, `${url.replace('/v/pdf.html', '/v/image.html')}&lang=fr`, info, guard);
    // Les deux onglets ouverts par le test lui-même.
    watch.popups.length = 0;
  },
);

folderTest(
  'Origin-Agent-Cluster is sent by the viewer pages, and not by the app',
  async ({ page, folder }) => {
    for (const path of ['/', '/drive', '/silent-renew.html']) {
      const response = await page.request.get(`${APP}${path}`);
      // L'éditeur Office en souffrirait : texte dans le désordre après une coupure (D-94).
      expect(response.headers()['origin-agent-cluster'], path).toBeUndefined();
    }
    for (const path of ['/v/pdf.html', '/v/image.html', '/v/text.html', '/v/absent']) {
      const response = await page.request.get(`${CONTENT}${path}`);
      expect(response.headers()['origin-agent-cluster'], path).toBe('?1');
    }
    await folder([file('douze.pdf', corpus.twelvePagesPdf())], ['douze.pdf']);
    const frame = await open(page, 'douze.pdf');
    await shown(frame, 'PDF affiché, 12 pages');
    // Indéfini là où le navigateur n'implémente pas la propriété.
    const target = await frameHandle(page, 'douze.pdf');
    expect(
      await target.evaluate(
        () => (window as { originAgentCluster?: boolean }).originAgentCluster ?? true,
      ),
    ).toBe(true);
    await close(page, 'douze.pdf');
  },
);

// --- Clavier, accessibilité, petit écran ---

/**
 * Touche tapée dans la page du cadre, et qui la fait disparaître. Chromium peut alors ne jamais
 * accuser réception, et `press` attendrait sans fin : c'est l'effet, vérifié ensuite, qui fait foi.
 */
function pressAway(page: Page, key: string): void {
  void page.keyboard.press(key).catch(() => undefined);
}

folderTest(
  'keyboard: arrows move between files, Escape closes and gives the focus back',
  async ({ page, folder }) => {
    await folder(
      [file('a.pdf', corpus.twelvePagesPdf()), file('b.png', corpus.largeImage(40, 40))],
      ['a.pdf', 'b.png'],
    );
    const trigger = nameButton(page, 'a.pdf');
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(viewer(page, 'a.pdf').getByRole('heading', { name: 'a.pdf' })).toBeFocused();
    await shown(frameOf(page, 'a.pdf'), 'PDF affiché, 12 pages');
    // axe parcourt aussi le cadre : ses résultats doivent le dire, sinon la page ne serait pas contrôlée.
    const inFrame = await new AxeBuilder({ page }).analyze();
    expect(inFrame.passes.some((pass) => pass.nodes.some((n) => n.target.length === 2))).toBe(true);
    await expectUsableScreen(page);

    await page.keyboard.press('ArrowRight');
    await shown(frameOf(page, 'b.png'), 'Image affichée');
    await expectUsableScreen(page);
    await page.keyboard.press('ArrowLeft');
    await shown(frameOf(page, 'a.pdf'), 'PDF affiché, 12 pages');

    // Les mêmes touches, focus dans la page du cadre : elle les transmet à l'appli.
    await frameOf(page, 'a.pdf').locator('#container').focus();
    pressAway(page, 'ArrowRight');
    await shown(frameOf(page, 'b.png'), 'Image affichée');
    await frameOf(page, 'b.png').locator('#container').focus();
    pressAway(page, 'ArrowLeft');
    await shown(frameOf(page, 'a.pdf'), 'PDF affiché, 12 pages');
    await frameOf(page, 'a.pdf').locator('#container').focus();
    pressAway(page, 'Escape');
    await expect(viewer(page, 'a.pdf')).toBeHidden();
    await expect(trigger).toBeFocused();
  },
);

folderTest('text layers stay out of the tab order', async ({ page, folder }) => {
  await folder([file('douze.pdf', corpus.twelvePagesPdf())], ['douze.pdf']);
  const frame = await open(page, 'douze.pdf');
  await shown(frame, 'PDF affiché, 12 pages');
  const layers = frame.locator('.textLayer');
  await expect(layers.first()).toBeVisible();
  for (const layer of await layers.all()) await expect(layer).toHaveAttribute('tabindex', '-1');
  const handle = await frameHandle(page, 'douze.pdf');
  await frame.locator('#container').focus();
  const visited: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    await page.keyboard.press('Tab');
    visited.push(
      await handle.evaluate(() =>
        document.hasFocus() ? (document.activeElement?.className ?? '') : '',
      ),
    );
  }
  expect(visited.filter((name) => name.includes('textLayer'))).toEqual([]);
  await close(page, 'douze.pdf');
});

folderTest(
  'from 640 px up, a long name keeps 14 rem beside the position',
  async ({ page, folder }) => {
    const long = `${'n'.repeat(80)}.pdf`;
    await folder(
      [file(long, corpus.twelvePagesPdf()), file('a.pdf', corpus.twelvePagesPdf())],
      [long, 'a.pdf'],
    );
    await open(page, long);
    const title = viewer(page, long).getByRole('heading', { name: long });
    const position = viewer(page, long).getByText(/^\d+ sur \d+$/);
    // La position la plus longue (« ou plus ») demande une seconde page de fichiers : écrite à la main.
    const longest = '12 sur 100 ou plus';
    for (const width of [640, 700, 768, 800, 850, 900, 1024, 1280]) {
      await page.setViewportSize({ width, height: 720 });
      for (const worst of [false, true]) {
        if (worst) {
          await position.evaluate((el, text) => {
            el.dataset.kept = el.textContent;
            el.textContent = text;
          }, longest);
        }
        const box = await title.boundingBox();
        expect(box?.width ?? 0, `nom à ${String(width)} px`).toBeGreaterThanOrEqual(14 * 16);
        await noViewerOverflow(page, `${String(width)} px`);
        if (worst) {
          await viewer(page, long)
            .getByText(longest)
            .evaluate((el) => {
              el.textContent = el.dataset.kept ?? null;
            });
        }
      }
    }
    await close(page, long);
  },
);

folderTest(
  'on a phone, a long name keeps one line and leaves the screen to the document',
  async ({ page, folder }) => {
    const long = '26-27_Association_Dossier de demande de bourse au mérite.pdf';
    await folder(
      [file(long, corpus.twelvePagesPdf()), file('a.pdf', corpus.twelvePagesPdf())],
      [long, 'a.pdf'],
    );
    await page.setViewportSize({ width: 390, height: 800 });
    const frame = await open(page, long);
    await shown(frame, 'PDF affiché, 12 pages');
    const dialog = viewer(page, long);
    const middle = async (target: Locator) => {
      const box = await target.boundingBox();
      if (box === null) throw new Error('élément sans boîte');
      return box.y + box.height / 2;
    };
    const title = await dialog.getByRole('heading', { name: long }).boundingBox();
    expect(title?.height ?? 99, 'nom sur une ligne').toBeLessThan(32);
    const shut = dialog.getByRole('button', { name: 'Fermer' });
    const position = await middle(dialog.getByText('1 sur 2', { exact: true }));
    expect(Math.abs(position - (await middle(shut))), 'position et boutons').toBeLessThan(4);
    const zoom = await middle(frame.getByRole('button', { name: 'Taille réelle' }));
    const field = await middle(frame.getByRole('textbox', { name: 'Page' }));
    expect(Math.abs(zoom - field), 'barre du PDF sur une ligne').toBeLessThan(4);
    const content = await frame.locator('#container').boundingBox();
    expect(content?.y ?? 999, 'début du document').toBeLessThan(170);
    await noViewerOverflow(page, 'nom long à 390 px');
    await noHorizontalScroll(await frameHandle(page, long), 'page à 390 px');
    await close(page, long);
  },
);

/** Entier, à l'arrondi d'un sous-pixel près (WebKit rend 0,997). */
const WHOLE = 0.99;

folderTest(
  '320 px wide with text at 200 %: nothing scrolls sideways and every command stays reachable',
  async ({ page, folder }) => {
    const long = `${'n'.repeat(80)}.pdf`;
    await folder(
      [file(long, corpus.twelvePagesPdf()), file('grande.png', corpus.largeImage())],
      [long, 'grande.png'],
    );
    await page.setViewportSize({ width: 320, height: 640 });
    const enlarge = () => {
      document.documentElement.style.fontSize = '200%';
    };
    for (const [name, ready] of [
      [long, 'PDF affiché, 12 pages'],
      ['grande.png', 'Image affichée'],
    ] as const) {
      const frame = await open(page, name);
      await shown(frame, ready);
      const handle = await frameHandle(page, name);
      await noHorizontalScroll(page, `appli ${name}`);
      await noHorizontalScroll(handle, `page ${name}`);
      await page.evaluate(enlarge);
      await handle.evaluate(enlarge);
      await settle(handle);
      // La visionneuse seule : la liste, derrière elle, déborde à 200 % (défaut antérieur, signalé).
      await noViewerOverflow(page, `fenêtre ${name}`);
      await noHorizontalScroll(handle, `page ${name}`);
      const shut = viewer(page, name).getByRole('button', { name: 'Fermer' });
      await expect(shut).toBeInViewport({ ratio: WHOLE });
      const actual = frame.getByRole('button', { name: 'Taille réelle' });
      // Sous la ligne de flottaison, on y va en défilant.
      await actual.scrollIntoViewIfNeeded();
      await expect(actual).toBeInViewport({ ratio: WHOLE });
      await actual.click();
      await expect(actual).toHaveAttribute('aria-pressed', 'true');
      await noHorizontalScroll(handle, `page ${name}, taille réelle`);
      await shut.scrollIntoViewIfNeeded();
      await shut.click();
      await expect(viewer(page, name)).toBeHidden();
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '';
      });
    }
  },
);
