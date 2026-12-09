import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // La synchronisation DAV parle à la pile de dev : elle tourne à part (pnpm dav:sync).
    exclude: [...configDefaults.exclude, 'compat/dav/**'],
  },
});
