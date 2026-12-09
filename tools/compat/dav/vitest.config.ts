import { defineConfig } from 'vitest/config';

// pnpm dav:sync : client CalDAV et CardDAV contre la pile de dev (pnpm dev:infra).
export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ['sync.int.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
