// Parcours de l'éditeur Office (pnpm e2e:office) : à part, car ils demandent Collabora (pnpm dev:office),
// une image de plus d'un gigaoctet que les autres parcours ne doivent pas télécharger.
import { defineConfig, devices } from '@playwright/test';
import { OFFICE_PARTS, projectsOf } from './e2e/parts.ts';

// La configuration commune rejette un morceau qui n'est pas des siens : le nôtre est mis de côté le temps de la lire.
const part = process.env.E2E_PART;
delete process.env.E2E_PART;
const { default: base } = await import('./playwright.config.ts');
if (part !== undefined) process.env.E2E_PART = part;

export default defineConfig({
  ...base,
  testIgnore: [],
  testMatch: 'office*.e2e.ts',
  timeout: 180_000,
  projects: projectsOf(
    [
      // Chromium passe tout, en deux projets : deux morceaux en CI (e2e/parts.ts).
      {
        name: 'office-chromium',
        use: { ...devices['Desktop Chrome'] },
        testMatch: ['office.e2e.ts', 'office-duo.e2e.ts'],
        grepInvert: /@phone/,
      },
      {
        name: 'office-chromium-coverage',
        use: { ...devices['Desktop Chrome'] },
        testMatch: 'office-coverage.e2e.ts',
        grepInvert: /@phone/,
      },
      { name: 'office-firefox', use: { ...devices['Desktop Firefox'] }, grep: /@browsers/ },
      // Ne se lance pas sur tous les postes de dev : image de conteneur de Playwright, ou CI.
      { name: 'office-webkit', use: { ...devices['Desktop Safari'] }, grep: /@browsers/ },
      {
        name: 'office-android',
        use: { ...devices['Pixel 7'], viewport: { width: 390, height: 760 } },
        grep: /@phone/,
      },
      { name: 'office-iphone', use: { ...devices['iPhone 15'] }, grep: /@phone/ },
    ],
    OFFICE_PARTS,
    part,
  ),
});
