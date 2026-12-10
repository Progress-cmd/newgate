import { defineConfig } from 'vitest/config';

// Monde mail de test (plan 2.2, tâche 4) : deux Stalwart, CoreDNS et Mailpit sur un réseau
// Docker dédié. Image Stalwart : publiée par défaut, NEWGATE_STALWART_IMAGE sinon.
export default defineConfig({
  test: {
    include: ['src/mail-world*.int.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 600_000,
  },
});
