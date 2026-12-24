import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Les tests *.int.test.ts démarrent un vrai Postgres et un vrai Stalwart (image publiée,
    // PUBLISHED_STALWART_IMAGE, ou NEWGATE_STALWART_IMAGE ; Docker requis).
    // Un Stalwart par fichier, en réseau hôte : un fichier à la fois, pour ne pas se disputer les ports.
    fileParallelism: false,
    globalSetup: './test/watchdog.ts',
    // En CI, chaque essai fini est écrit : le garde de durée s'appuie sur cette liste.
    reporters: process.env.CI ? ['verbose'] : ['default'],
    testTimeout: 120_000,
    hookTimeout: 300_000,
  },
});
