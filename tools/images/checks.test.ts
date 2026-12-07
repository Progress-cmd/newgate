import { describe, expect, it } from 'vitest';
import { checkConfigErrorExit, checkForbiddenPaths, checkNonRoot } from './checks.ts';

describe('checkNonRoot', () => {
  it.each(['', 'root', '0', '0:0', 'root:root'])('rejects user %j', (user) => {
    expect(checkNonRoot(user).ok).toBe(false);
  });

  it.each(['node', '1000', '1000:1000', 'caddy'])('accepts user %j', (user) => {
    expect(checkNonRoot(user).ok).toBe(true);
  });
});

describe('checkForbiddenPaths', () => {
  const clean = [
    '/app/package.json',
    '/app/apps/core/src/main.ts',
    '/app/node_modules/.pnpm/zod@4.6.7/node_modules/zod/index.js',
  ];

  it('accepts an image with only runtime files', () => {
    expect(checkForbiddenPaths(clean)).toEqual({ name: 'chemins interdits', ok: true, detail: '' });
  });

  it.each([
    '/app/.env',
    '/app/.git',
    '/app/.git/config',
    '/app/node_modules/.pnpm/vitest@5.1.2/node_modules/vitest/index.js',
    '/app/node_modules/.pnpm/typescript@6.0.3/node_modules/typescript/lib/tsc.js',
    '/app/node_modules/.pnpm/tsx@4.20.0/node_modules/tsx/dist/cli.mjs',
    '/app/node_modules/.pnpm/eslint@10.16.0/node_modules/eslint/bin/eslint.js',
    '/app/apps/core/src/app.test.ts',
    '/app/apps/web/src/shell/shell.test.tsx',
    '/app/tools/boundaries/fixtures/ui-to-backend/a.ts',
    '/app/infra/services/caddy/data/caddy/pki/authorities/local/root.key',
  ])('flags %s', (path) => {
    const result = checkForbiddenPaths([...clean, path]);
    expect(result.ok).toBe(false);
    expect(result.detail).toContain(path);
  });

  it('ignores tests and fixtures shipped inside third-party packages', () => {
    expect(
      checkForbiddenPaths([
        '/app/node_modules/.pnpm/zod@4.6.7/node_modules/zod/src/v4/core/tests/extend.test.ts',
        '/app/node_modules/.pnpm/fast-uri@4.2.4/node_modules/fast-uri/test/fixtures/a.json',
      ]).ok,
    ).toBe(true);
  });

  it('flags a .env even inside node_modules', () => {
    expect(checkForbiddenPaths(['/app/node_modules/.pnpm/x@1/node_modules/x/.env']).ok).toBe(false);
  });

  it('does not flag look-alike names', () => {
    expect(
      checkForbiddenPaths([
        '/app/node_modules/.pnpm/eslint-visitor-keys-nope@1/x.js',
        '/app/env.ts',
      ]).ok,
    ).toBe(true);
  });
});

describe('checkConfigErrorExit', () => {
  const log = '{"level":60,"name":"core","issues":[],"msg":"configuration invalide"}\n';

  it('accepts exit 1 with the "configuration invalide" log line', () => {
    expect(checkConfigErrorExit({ status: 1, output: log }).ok).toBe(true);
  });

  it('rejects another exit code', () => {
    expect(checkConfigErrorExit({ status: 0, output: log }).ok).toBe(false);
  });

  it('rejects a crash before the configuration is read', () => {
    const result = checkConfigErrorExit({
      status: 1,
      output:
        'Error [ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX]: TypeScript parameter property is not supported',
    });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX');
  });
});

describe('selectImages', () => {
  it('selects every image by default', async () => {
    const { IMAGES, selectImages } = await import('./images.ts');
    expect(selectImages([])).toEqual(IMAGES);
  });

  it('rejects an unknown image', async () => {
    const { selectImages } = await import('./images.ts');
    expect(() => selectImages(['core', 'nope'])).toThrow('image inconnue : nope');
  });
});
