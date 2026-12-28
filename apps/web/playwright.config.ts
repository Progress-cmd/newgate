// Parcours E2E de l'interface (pnpm e2e) : version construite (vite preview, CSP stricte) derrière
// Caddy, contre la vraie pile de dev (Keycloak, core). Prérequis : pnpm dev:infra.
import { defineConfig, devices } from '@playwright/test';
import { E2E_PARTS, projectsOf } from './e2e/parts.ts';

const ROOT = '../..';

// Émulation mobile de Chromium : un cadre `sandbox` placé dans un autre processus reçoit la densité d'écran
// en double, et la visionneuse s'y rend 2,6 fois trop étroite (mesuré : 122 px de large pour un cadre de 320).
// Les parcours de la visionneuse et de l'aperçu du Markdown ont donc leurs projets, sans cette séparation ;
// `chromium` la garde. L'artefact n'est constaté qu'en émulation : rien n'est vérifié sur un vrai Chrome Android. Un seul drapeau : un
// `--disable-features` remplacerait la liste que Playwright passe déjà.
// `office*` reste à sa propre configuration : un `testIgnore` de projet remplace celui du haut.
// `large-text` : réglage propre à Chromium, qui empêche WebKit de démarrer ; un seul essai, dans `chromium`.
const LARGE_TEXT = 'large-text.e2e.ts';
const MOBILE_IGNORE = ['viewer.e2e.ts', 'markdown.e2e.ts', 'office*.e2e.ts', LARGE_TEXT];

const PHONE_VIEWER = {
  testMatch: ['viewer.e2e.ts', 'markdown.e2e.ts'],
  launchOptions: { args: ['--disable-site-isolation-trials'] },
};

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.ts',
  // L'éditeur Office a sa propre configuration (playwright.office.config.ts).
  testIgnore: '**/office*.e2e.ts',
  globalSetup: './e2e/global-setup.ts',
  // Un seul navigateur à la fois : les comptes de démonstration sont partagés.
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  forbidOnly: !!process.env.CI,
  reporter: [['list']],
  use: {
    baseURL: 'https://newgate.localhost',
    // Certificats de la CA interne de Caddy (dev seulement).
    ignoreHTTPSErrors: true,
    locale: 'fr-FR',
    trace: 'retain-on-failure',
  },
  projects: projectsOf(
    [
      // L'agenda tourne sous deux fuseaux (projets paris et new-york) plutôt que sous celui du poste.
      {
        name: 'chromium',
        use: { ...devices['Desktop Chrome'] },
        testIgnore: ['calendar.e2e.ts', 'office*.e2e.ts'],
      },
      {
        name: 'paris',
        use: { ...devices['Desktop Chrome'], timezoneId: 'Europe/Paris' },
        testMatch: 'calendar.e2e.ts',
      },
      {
        name: 'new-york',
        use: { ...devices['Desktop Chrome'], timezoneId: 'America/New_York' },
        testMatch: 'calendar.e2e.ts',
      },
      // Les parcours des fichiers (téléversement, téléchargement, statuts d'analyse, visionneuse) tournent
      // aussi sur Firefox et WebKit. Les statuts exigent le worker et `clamd` de la pile de dev (pnpm dev:worker).
      {
        name: 'firefox',
        use: { ...devices['Desktop Firefox'] },
        testMatch: [
          'drive.e2e.ts',
          'antivirus.e2e.ts',
          'viewer.e2e.ts',
          'text.e2e.ts',
          'markdown.e2e.ts',
        ],
      },
      {
        name: 'webkit',
        use: { ...devices['Desktop Safari'] },
        testMatch: [
          'drive.e2e.ts',
          'antivirus.e2e.ts',
          'viewer.e2e.ts',
          'text.e2e.ts',
          'markdown.e2e.ts',
        ],
      },
      // Mobile (D-27) : les deux parcours. WebKit ne se lance pas sur tous les postes de dev : en CI.
      { name: 'mobile-chrome', use: { ...devices['Pixel 7'] }, testIgnore: MOBILE_IGNORE },
      // Redistribution à 320 px de large (WCAG 1.4.10) : aucun défilement horizontal.
      {
        name: 'reflow-320',
        use: { ...devices['Pixel 7'], viewport: { width: 320, height: 640 } },
        testIgnore: MOBILE_IGNORE,
      },
      {
        name: 'mobile-chrome-viewer',
        testMatch: PHONE_VIEWER.testMatch,
        use: { ...devices['Pixel 7'], launchOptions: PHONE_VIEWER.launchOptions },
      },
      {
        name: 'reflow-320-viewer',
        testMatch: PHONE_VIEWER.testMatch,
        use: {
          ...devices['Pixel 7'],
          viewport: { width: 320, height: 640 },
          launchOptions: PHONE_VIEWER.launchOptions,
        },
      },
      ...(process.env.CI
        ? [
            {
              name: 'mobile-safari',
              use: { ...devices['iPhone 15'] },
              testIgnore: ['office*.e2e.ts', LARGE_TEXT],
            },
          ]
        : []),
    ],
    E2E_PARTS,
    process.env.E2E_PART,
  ),
  webServer: [
    {
      command: `pnpm exec tsx ${ROOT}/tools/devstack/run-app.ts core --once`,
      url: 'http://127.0.0.1:3000/health/ready',
      reuseExistingServer: true,
      timeout: 60_000,
      stdout: 'ignore',
    },
    {
      // Version construite par `pnpm e2e` (racine) avant le lancement des tests.
      command: 'pnpm exec vite preview',
      url: 'http://127.0.0.1:5173/',
      reuseExistingServer: true,
      timeout: 30_000,
    },
  ],
});
