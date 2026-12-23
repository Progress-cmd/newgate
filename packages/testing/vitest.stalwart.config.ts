import { defineConfig } from 'vitest/config';

// Faits de la version épinglée de Stalwart (D-67) : image publiée par défaut ; le workflow
// stalwart.yml pose NEWGATE_STALWART_IMAGE=newgate-stalwart:local, l'image qu'il vient de construire.
export default defineConfig({
  test: {
    include: ['src/stalwart*.int.test.ts'],
    // Les faits 9 et 10 attendent deux démarrages et les règles antispam : 45 s sur un poste, plus de 120 s en CI.
    testTimeout: 240_000,
    hookTimeout: 300_000,
  },
});
