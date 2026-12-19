import { defineConfig } from 'vitest/config';

// Hôte WOPI contre le validateur de Microsoft et contre le vrai Collabora (tâche CI `office`, D-86).
export default defineConfig({
  test: {
    include: ['compat/office/**/*.int.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 900_000,
    // Collabora et le validateur ne tournent jamais ensemble : la mémoire est comptée.
    fileParallelism: false,
  },
});
