import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: './test-setup/temp-dir.ts',
    // Les tests lancent sh, docker et node : 5 s (défaut de vitest) ne suffisent pas quand pnpm check fait
    // tourner tous les paquets à la fois, Testcontainers compris (même délai que les autres paquets).
    testTimeout: 60_000,
    // La synchronisation DAV parle à la pile de dev : elle tourne à part (pnpm dav:sync),
    // comme le monde mail (pnpm test:mail) et l'éditeur Office (pnpm test:office ; ses tests unitaires restent ici).
    exclude: [
      ...configDefaults.exclude,
      'compat/dav/**',
      'compat/mail/**',
      'compat/office/**/*.int.test.ts',
    ],
  },
});
