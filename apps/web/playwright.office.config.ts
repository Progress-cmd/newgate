// Parcours de l'éditeur Office (pnpm e2e:office) : à part, car ils demandent Collabora (pnpm dev:office),
// une image de plus d'un gigaoctet que les autres parcours ne doivent pas télécharger.
import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config.ts';

export default defineConfig({
  ...base,
  testIgnore: [],
  testMatch: 'office.e2e.ts',
  timeout: 180_000,
  projects: [{ name: 'office-chromium', use: { ...devices['Desktop Chrome'] } }],
});
