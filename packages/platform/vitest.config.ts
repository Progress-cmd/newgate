import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Les tests *.int.test.ts démarrent un vrai Postgres (Docker requis).
    testTimeout: 120_000,
    hookTimeout: 180_000,
  },
});
