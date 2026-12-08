import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    // Comme apps/web : axe sous jsdom dépasse 5 s quand la CI fait tourner tous les paquets à la fois.
    testTimeout: 30_000,
  },
});
