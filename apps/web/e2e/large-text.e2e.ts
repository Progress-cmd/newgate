import type { Page } from '@playwright/test';
import { ALICE, APP, expect, login, test } from './fixtures.ts';

// Texte agrandi à 200 % dans les réglages du téléphone (WCAG 1.4.4) : rien ne sort de l'écran, rien n'est coupé.
test.use({ launchOptions: { args: ['--blink-settings=defaultFontSize=32'] } });

const PAGES = [
  '/',
  '/drive',
  '/mail',
  '/mail/addresses',
  '/mail/compose',
  '/calendar',
  '/contacts',
  '/sync',
  '/source',
];

const overflow = (page: Page) =>
  page.evaluate(() => {
    const root = document.documentElement;
    const labels = [...document.querySelectorAll('nav[aria-label="Applications"] a span')];
    const cut = labels
      .filter((label) => label.scrollWidth > label.clientWidth)
      .map((label) => label.textContent);
    return {
      beyond: Math.max(0, root.scrollWidth - root.clientWidth),
      cut,
      named: labels.length > 0,
    };
  });

test('text at 200 % stays on the screen of a phone', async ({ page }, info) => {
  test.skip(info.project.name !== 'chromium', 'réglage propre à Chromium, un seul essai suffit');
  await login(page, ALICE);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of PAGES) {
    await page.goto(APP + path);
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    await expect
      .poll(() => overflow(page), { message: path, timeout: 5_000 })
      .toEqual({ beyond: 0, cut: [], named: path !== '/source' });
  }
});
