import { defineConfig } from 'vitest/config';

// Faits de la version épinglée de Stalwart (D-67) : image `newgate-stalwart:local` requise,
// construite par `pnpm images:build stalwart` (ou NEWGATE_STALWART_IMAGE).
export default defineConfig({
  test: {
    include: ['src/stalwart*.int.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 300_000,
  },
});
