import { defineConfig } from 'vitest/config';

// Monde mail de test contre les outils d'administration et les clients (tâche CI `mail`, D-79).
export default defineConfig({
  test: {
    include: ['compat/mail/**/*.int.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 600_000,
  },
});
