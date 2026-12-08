// Parcours E2E de l'interface (pnpm e2e) : version construite (vite preview, CSP stricte) derrière
// Caddy, contre la vraie pile de dev (Keycloak, core). Prérequis : pnpm dev:infra.
import { defineConfig, devices } from '@playwright/test';

const ROOT = '../..';

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.ts',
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
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    // Le parcours des fichiers (téléversement, téléchargement) tourne aussi sur Firefox et WebKit.
    { name: 'firefox', use: { ...devices['Desktop Firefox'] }, testMatch: 'drive.e2e.ts' },
    { name: 'webkit', use: { ...devices['Desktop Safari'] }, testMatch: 'drive.e2e.ts' },
  ],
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
