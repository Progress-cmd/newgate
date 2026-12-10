import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Les tests *.int.test.ts démarrent un vrai Postgres (Docker requis).
    testTimeout: 120_000,
    hookTimeout: 180_000,
    // Les faits de Stalwart exigent l'image locale : `pnpm test:stalwart` (workflow stalwart.yml) ;
    // le monde mail, `pnpm test:mail` (tâche CI mail).
    exclude: [
      ...configDefaults.exclude,
      'src/stalwart*.int.test.ts',
      'src/mail-world*.int.test.ts',
    ],
  },
});
