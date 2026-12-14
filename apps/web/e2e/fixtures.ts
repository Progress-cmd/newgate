import { AxeBuilder } from '@axe-core/playwright';
import { test as base, expect, type Locator, type Page } from '@playwright/test';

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
export const test = base.extend<{ guard: undefined }>({
  guard: [
    async ({ page }, use) => {
      const problems: string[] = [];
      // La page de l'éditeur a sa propre CSP ; Firefox y signale des styles que Collabora pose lui-même.
      await page.addInitScript((office) => {
        if (globalThis.location.href.startsWith(office)) return;
        document.addEventListener('securitypolicyviolation', (event) => {
          console.error(
            `Content Security Policy violation: ${event.violatedDirective} ${event.blockedURI}`,
          );
        });
      }, OFFICE);
      page.on('console', (message) => {
        if (message.location().url.startsWith(OFFICE)) return;
        if (/content.security.policy/i.test(message.text())) problems.push(message.text());
      });
      page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
      await use(undefined);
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

/**
 * Contrôles de chaque écran : aucune violation axe (WCAG 2.2 AA), et aucun défilement horizontal, y
 * compris sur mobile (D-27, sous 400 px de large).
 */
export async function expectUsableScreen(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const root = document.documentElement;
    return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth };
  });
  expect(overflow.scrollWidth, 'défilement horizontal').toBeLessThanOrEqual(overflow.clientWidth);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const violations = results.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  );
  expect(violations).toEqual([]);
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
