import { AxeBuilder } from '@axe-core/playwright';
import {
  type Browser,
  expect,
  type Locator,
  type Page,
  test as base,
  type TestInfo,
} from '@playwright/test';

export { expect };

export interface DemoUser {
  username: string;
  password: string;
  name: string;
  tenant: string;
}

export const ALICE: DemoUser = {
  username: 'alice@acme.test',
  password: 'dev-alice-password',
  name: 'Alice Acme',
  tenant: 'Acme',
};
/** Du même espace qu'Alice : on partage avec elle. Créée par `pnpm db:seed`. */
export const CAROL: DemoUser = {
  username: 'carol@acme.test',
  password: 'dev-carol-password',
  name: 'Carol Acme',
  tenant: 'Acme',
};
export const BOB: DemoUser = {
  username: 'bob@globex.test',
  password: 'dev-bob-password',
  name: 'Bob Globex',
  tenant: 'Globex',
};

export const APP = 'https://newgate.localhost';
const OFFICE = 'https://office.newgate.localhost/';
export const AUTH_HOST = 'auth.newgate.localhost';

/**
 * Chaque test échoue sur toute violation de CSP (console du navigateur ou événement
 * securitypolicyviolation) et sur toute erreur JavaScript non rattrapée de l'interface.
 */
export const test = base.extend<{
  /** Déjà posée sur `page` ; à poser sur tout autre onglet que le test ouvre lui-même. */
  guard: (tab: Page) => Promise<void>;
  expectedViolations: RegExp[];
}>({
  // Une violation provoquée par le test lui-même (une tentative qui doit être bloquée) : il l'ajoute ici.
  // eslint-disable-next-line no-empty-pattern -- Playwright exige le motif, même vide.
  expectedViolations: async ({}, provide) => {
    await provide([]);
  },
  guard: [
    async ({ page, browserName, expectedViolations }, use) => {
      const problems: string[] = [];
      // La page de l'éditeur a sa propre CSP. Seul Firefox y signale des styles que Collabora
      // pose lui-même : on n'excuse que ceux-là. Toute autre violation, dont un appel vers un
      // site extérieur après un changement d'image, fait échouer le test.
      const excused = (url: string, text: string): boolean =>
        browserName === 'firefox' &&
        (url.startsWith(OFFICE) || text.includes(` in ${OFFICE}`)) &&
        /style-src/i.test(text);
      const attach = async (tab: Page) => {
        await tab.addInitScript(() => {
          document.addEventListener('securitypolicyviolation', (event) => {
            console.error(
              // L'adresse de la page dit d'où vient la violation : la console ne le dit pas toujours.
              `Content Security Policy violation: ${event.violatedDirective} ${event.blockedURI} in ${event.documentURI}`,
            );
          });
        });
        tab.on('console', (message) => {
          const text = message.text();
          if (!/content.security.policy/i.test(text)) return;
          if (excused(message.location().url, text)) return;
          if (expectedViolations.some((expected) => expected.test(text))) return;
          problems.push(text);
        });
        tab.on('pageerror', (error) => {
          // WebKit remonte comme erreur de page le refus du bac à sable (navigation de l'onglet tentée).
          if (expectedViolations.some((expected) => expected.test(error.message))) return;
          problems.push(`pageerror: ${error.message}`);
        });
      };
      await attach(page);
      await use(attach);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

/** Connexion par le formulaire Keycloak, depuis l'accueil. */
export async function login(page: Page, user: DemoUser): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await page.waitForURL((url) => url.hostname === AUTH_HOST);
  // Organisations activées : Keycloak demande l'identifiant, puis le mot de passe.
  await page.locator('#username').fill(user.username);
  await page.locator('#kc-login').click();
  await page.locator('#password').fill(user.password);
  await page.locator('#kc-login').click();
  await page.waitForURL(`${APP}/`);
  await expect(
    page.getByRole('heading', { level: 1, name: `Bienvenue, ${user.name}` }),
  ).toBeVisible();
}

/** Une autre personne, dans son propre navigateur, réglé comme celui du projet. */
export async function signInApart(
  browser: Browser,
  info: TestInfo,
  guard: (tab: Page) => Promise<void>,
  who: DemoUser,
): Promise<Page> {
  const { viewport, userAgent, isMobile, hasTouch, deviceScaleFactor } = info.project.use;
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    locale: 'fr-FR',
    ...(viewport === undefined ? {} : { viewport }),
    ...(userAgent === undefined ? {} : { userAgent }),
    ...(isMobile === undefined ? {} : { isMobile }),
    ...(hasTouch === undefined ? {} : { hasTouch }),
    ...(deviceScaleFactor === undefined ? {} : { deviceScaleFactor }),
  });
  const tab = await context.newPage();
  await guard(tab);
  await login(tab, who);
  return tab;
}

/**
 * Contrôles de chaque écran : aucune violation axe (WCAG 2.2 AA), et aucun défilement horizontal, y
 * compris sur mobile (D-27, sous 400 px de large).
 */
export async function expectUsableScreen(page: Page): Promise<void> {
  // Après un changement de taille, la page se remet en place au rendu suivant.
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const root = document.documentElement;
          return root.scrollWidth - root.clientWidth;
        }),
      { message: 'défilement horizontal', timeout: 2_000 },
    )
    .toBeLessThanOrEqual(0);
  // Rien ne sort du cadre par le bas : un texte masqué échappé d'une zone qui défile allonge la page à vide.
  const beyond = await page.evaluate(() => {
    const frame = document.querySelector('#root > *');
    if (frame === null) return 0;
    const bottom = frame.getBoundingClientRect().bottom + window.scrollY;
    return Math.round(document.documentElement.scrollHeight - Math.max(bottom, window.innerHeight));
  });
  expect(beyond, 'page plus longue que son cadre').toBeLessThanOrEqual(1);
  // Une page défilée glisse sous la barre du haut : axe prendrait un lien à demi couvert pour trop petit.
  // Un menu ouvert, lui, se fermerait avec le défilement.
  await page.evaluate(() => {
    if (document.querySelector('[role="menu"]') === null) window.scrollTo(0, 0);
  });
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const violations = results.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  );
  expect(violations).toEqual([]);
}

/** Ouvre une appli par la barre du cadre, présente sur chaque page. */
export async function openApp(page: Page, name: string): Promise<void> {
  const link = page
    .getByRole('navigation', { name: 'Applications' })
    .getByRole('link', { name, exact: true });
  await expectInViewport(link);
  await link.click();
}

/** Suit un lien de la barre latérale, repliée derrière un bouton sur petit écran. */
export async function openSection(page: Page, name: string, menu = 'Menu'): Promise<void> {
  const toggle = page.getByRole('button', { name: menu, exact: true });
  if (await toggle.isVisible()) await toggle.click();
  await page.locator('nav:not([aria-label="Applications"])').getByRole('link', { name }).click();
}

/** Fichiers : choisit une entrée de « Nouveau » (en tête de la barre latérale, flottant sur petit écran). */
export async function newItem(page: Page, entry: string): Promise<void> {
  await page.getByRole('button', { name: 'Nouveau', exact: true }).click();
  await page.getByRole('menuitem', { name: entry, exact: true }).click();
}

/** Cible tactile d'au moins 24 × 24 px (WCAG 2.5.8). */
export async function expectTouchTarget(target: Locator): Promise<void> {
  const box = await target.boundingBox();
  expect(box, 'cible absente').not.toBeNull();
  expect(box?.width ?? 0).toBeGreaterThanOrEqual(24);
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(24);
}

/** Élément entièrement dans la fenêtre, à gauche comme à droite (un menu ne sort pas de l'écran). */
export async function expectInViewport(target: Locator): Promise<void> {
  const box = await target.boundingBox();
  const width = target.page().viewportSize()?.width ?? 0;
  expect(box, 'élément absent').not.toBeNull();
  expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
}

/** Appuie sur Tab jusqu'à ce que `target` ait le focus (au plus `max` fois). */
export async function tabTo(page: Page, target: Locator, max = 25): Promise<void> {
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((el) => el === document.activeElement)) return;
  }
  throw new Error(`élément jamais atteint au clavier après ${String(max)} tabulations`);
}

/** URL des navigations du cadre principal (pour détecter un passage par Keycloak). */
export function recordNavigations(page: Page): string[] {
  const urls: string[] = [];
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) urls.push(frame.url());
  });
  return urls;
}
