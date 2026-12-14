// Parcours de l'éditeur Office (pnpm e2e:office) : à part, car ils demandent Collabora (pnpm dev:office),
// une image de plus d'un gigaoctet que les autres parcours ne doivent pas télécharger.
import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config.ts';

export default defineConfig({
  ...base,
  testIgnore: [],
  testMatch: 'office*.e2e.ts',
  timeout: 180_000,
  projects: [
    { name: 'office-chromium', use: { ...devices['Desktop Chrome'] }, grepInvert: /@phone/ },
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
});
