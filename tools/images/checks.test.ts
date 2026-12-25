import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkCompressed,
  checkConfigErrorExit,
  checkForbiddenPaths,
  checkNonRoot,
  checkOfficeSite,
  checkOfficeTemplates,
  checkPdfPassword,
  checkRefusedStart,
  checkRuntimeConfig,
  checkNoEnterpriseCode,
  checkNoRequestLog,
  checkSpamRules,
  checkStalwartVersion,
  checkViewerResponse,
} from './checks.ts';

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
    '/app/packages/platform/src/db/__fixtures__/migrations-ok/0001_init.sql',
    '/app/apps/core/vitest.config.ts',
    '/app/packages/testing/src/index.ts',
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

describe('checkPdfPassword', () => {
  it('wants the text hidden, then back', () => {
    const run = (output: string, status = 0) => checkPdfPassword({ status, output }).ok;
    expect(run('clair avec mot de passe : false ; sans : true\n')).toBe(true);
    expect(run('clair avec mot de passe : true ; sans : true\n')).toBe(false);
    expect(run('clair avec mot de passe : false ; sans : true\n', 1)).toBe(false);
    expect(run('')).toBe(false);
  });
});

describe('checkOfficeTemplates', () => {
  const dir = '/app/modules/drive/src/office/templates';
  const present = ['docx', 'xlsx', 'pptx'].map((ext) => `${dir}/blank.${ext}`);

  it('accepts an image that carries the three blank documents', () => {
    expect(checkOfficeTemplates(['/app/package.json', ...present])).toEqual({
      name: 'modèles de documents vierges',
      ok: true,
      detail: '',
    });
  });

  it.each(['docx', 'xlsx', 'pptx'])('names the missing %s template', (ext) => {
    const result = checkOfficeTemplates(present.filter((path) => !path.endsWith(`.${ext}`)));
    expect(result.ok).toBe(false);
    expect(result.detail).toBe(`blank.${ext}`);
  });

  it('does not take a template found elsewhere for the real one', () => {
    expect(checkOfficeTemplates(present.map((path) => path.replace('/drive/', '/other/'))).ok).toBe(
      false,
    );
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
  it('selects every image but the slow builds by default', async () => {
    const { IMAGES, selectImages } = await import('./images.ts');
    expect(selectImages([])).toEqual(IMAGES.filter((image) => image.slow !== true));
  });

  it('rejects an unknown image', async () => {
    const { selectImages } = await import('./images.ts');
    expect(() => selectImages(['core', 'nope'])).toThrow('image inconnue : nope');
  });
});

describe('checkWebHeaders', () => {
  const csp = "default-src 'self'; script-src 'self'";
  const headers = {
    'content-security-policy': csp,
    'strict-transport-security': 'max-age=63072000; includeSubDomains',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-opener-policy': 'same-origin',
    'permissions-policy': 'camera=(), microphone=()',
  };

  it('accepts the production headers with the expected policy', async () => {
    const { checkWebHeaders } = await import('./checks.ts');
    expect(checkWebHeaders(headers, csp)).toEqual({
      name: 'en-têtes de sécurité',
      ok: true,
      detail: '',
    });
  });

  it('rejects a policy that differs by one character', async () => {
    const { checkWebHeaders } = await import('./checks.ts');
    const result = checkWebHeaders({ ...headers, 'content-security-policy': `${csp} ` }, csp);
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('content-security-policy');
  });

  it.each([
    'strict-transport-security',
    'x-content-type-options',
    'referrer-policy',
    'cross-origin-opener-policy',
    'permissions-policy',
  ])('rejects a missing %s', async (name) => {
    const { checkWebHeaders } = await import('./checks.ts');
    const rest = Object.fromEntries(Object.entries(headers).filter(([key]) => key !== name));
    expect(checkWebHeaders(rest, csp).detail).toContain(name);
  });

  // D-94 : réservé aux pages de visionneuse. Sur l'appli, l'éditeur Office passe dans un autre processus de
  // Chrome et rend dans le désordre le texte tapé pendant une coupure.
  it('rejects an origin-agent-cluster on the app', async () => {
    const { checkWebHeaders } = await import('./checks.ts');
    const result = checkWebHeaders({ ...headers, 'origin-agent-cluster': '?1' }, csp);
    expect(result.detail).toContain('origin-agent-cluster');
  });

  it('rejects a Server header', async () => {
    const { checkWebHeaders } = await import('./checks.ts');
    expect(checkWebHeaders({ ...headers, server: 'Caddy' }, csp).detail).toContain('server');
  });
});

describe('checkStatus', () => {
  it('compares the status of a request', async () => {
    const { checkStatus } = await import('./checks.ts');
    expect(checkStatus('ressource absente', 404, 404).ok).toBe(true);
    expect(checkStatus('ressource absente', 200, 404)).toEqual({
      name: 'ressource absente',
      ok: false,
      detail: 'statut 200 au lieu de 404',
    });
  });
});

describe('checkMissingAsset', () => {
  const csp = "default-src 'self'";
  const secure = {
    'content-security-policy': csp,
    'strict-transport-security': 'max-age=63072000; includeSubDomains',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-opener-policy': 'same-origin',
    'permissions-policy': 'camera=()',
  };

  it('accepts a 404 with the security headers and no long-lived cache', async () => {
    const { checkMissingAsset } = await import('./checks.ts');
    expect(checkMissingAsset(404, { ...secure, 'cache-control': 'no-store' }, csp).ok).toBe(true);
  });

  it('rejects a 404 cached as immutable (a deploy race would stick for a year)', async () => {
    const { checkMissingAsset } = await import('./checks.ts');
    const result = checkMissingAsset(
      404,
      { ...secure, 'cache-control': 'public, max-age=31536000, immutable' },
      csp,
    );
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('immutable');
  });

  it('rejects an error response without the security headers', async () => {
    const { checkMissingAsset } = await import('./checks.ts');
    const result = checkMissingAsset(404, { server: 'Caddy' }, csp);
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('content-security-policy');
    expect(result.detail).toContain('server');
  });

  it('rejects a status other than 404', async () => {
    const { checkMissingAsset } = await import('./checks.ts');
    expect(checkMissingAsset(200, secure, csp).detail).toContain('statut 200');
  });
});

describe('checkRefusedStart', () => {
  it('accepts exit 1 with a message naming the variable', () => {
    const run = { status: 1, output: 'web : NEWGATE_OIDC_ISSUER invalide (URL https:// attendue)' };
    expect(checkRefusedStart('sans configuration', run, 'NEWGATE_OIDC_ISSUER').ok).toBe(true);
  });

  it('rejects a container that starts anyway or blames another variable', () => {
    expect(checkRefusedStart('x', { status: 0, output: '' }, 'NEWGATE_OIDC_ISSUER').ok).toBe(false);
    const other = { status: 1, output: 'web : NEWGATE_SOURCE_URL invalide' };
    expect(checkRefusedStart('x', other, 'NEWGATE_OIDC_ORIGIN').ok).toBe(false);
  });
});

describe('checkRuntimeConfig', () => {
  const expected = {
    oidcIssuer: 'https://auth.example.org/realms/newgate',
    oidcClientId: 'newgate-web',
    sourceUrl: 'https://code.example.org/newgate',
  };
  const headers = {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
  };

  it('accepts the expected JSON, never cached', () => {
    expect(checkRuntimeConfig(200, headers, expected, expected).ok).toBe(true);
  });

  it('rejects a cached response, another body or another status', () => {
    expect(
      checkRuntimeConfig(200, { ...headers, 'cache-control': 'no-cache' }, expected, expected).ok,
    ).toBe(false);
    expect(checkRuntimeConfig(200, headers, { ...expected, oidcClientId: 'x' }, expected).ok).toBe(
      false,
    );
    expect(checkRuntimeConfig(404, headers, expected, expected).ok).toBe(false);
    expect(
      checkRuntimeConfig(200, { ...headers, 'content-type': 'text/html' }, expected, expected).ok,
    ).toBe(false);
  });
});

describe('checkNoEnterpriseCode', () => {
  it('passes a binary without the Enterprise licensing code', () => {
    expect(checkNoEnterpriseCode('stalwart 1.2.4\nhttps://stalw.art/docs').ok).toBe(true);
  });

  it.each([
    'https://license.stalw.art/api/license/',
    'Attempting to renew Enterprise license from license.stalw.art',
  ])('flags %j', (marker) => {
    const result = checkNoEnterpriseCode(`abc\n${marker}\nxyz`);
    expect(result.ok).toBe(false);
    expect(result.detail).toMatch(/license/);
  });
});

describe('checkStalwartVersion', () => {
  it('expects the pinned version in the output of --version', () => {
    expect(checkStalwartVersion({ status: 0, output: 'stalwart 1.2.4\n' }, 'v1.2.4').ok).toBe(true);
    expect(checkStalwartVersion({ status: 0, output: 'stalwart 1.2.3\n' }, 'v1.2.4').ok).toBe(
      false,
    );
    expect(checkStalwartVersion({ status: 1, output: '' }, 'v1.2.4').ok).toBe(false);
  });
});

describe('checkSpamRules', () => {
  const rules = JSON.stringify({ SpamRule: [], SpamTag: [], HttpLookup: [] });
  const digest = createHash('sha256').update(rules).digest('hex');

  it('accepts the rules file whose digest is the pinned one', () => {
    expect(checkSpamRules(Buffer.from(rules), digest).ok).toBe(true);
  });

  it('rejects a missing file or another digest', () => {
    expect(checkSpamRules(null, digest).ok).toBe(false);
    expect(checkSpamRules(Buffer.from(`${rules} `), digest).ok).toBe(false);
  });
});

describe('checkOfficeSite', () => {
  const app = 'https://app.example.org';
  const refused = { 'strict-transport-security': 'max-age=1', 'x-content-type-options': 'nosniff' };
  const page = { ...refused, 'content-security-policy': `frame-ancestors ${app}` };

  it('accepts HSTS everywhere, no server name and the app as only frame', () => {
    expect(checkOfficeSite(page, refused, app).ok).toBe(true);
  });

  it.each([
    [{ ...page, server: 'Caddy' }, refused],
    [page, { ...refused, server: 'Caddy' }],
    [page, { 'x-content-type-options': 'nosniff' }],
    [{ ...page, 'x-content-type-options': 'nosniff, nosniff' }, refused],
    [{ ...page, 'content-security-policy': "default-src 'none'" }, refused],
  ])('refuses %j, %j', (badPage, badRefusal) => {
    expect(checkOfficeSite(badPage, badRefusal, app).ok).toBe(false);
  });
});

describe('checkViewerResponse', () => {
  const csp = "default-src 'none'; sandbox allow-scripts";
  const headers = {
    'content-security-policy': csp,
    'referrer-policy': 'no-referrer',
    'origin-agent-cluster': '?1',
    'access-control-allow-origin': '*',
    'x-content-type-options': 'nosniff',
  };

  it('accepts the expected status with every header', () => {
    expect(checkViewerResponse('page', { status: 200, headers }, 200, csp).ok).toBe(true);
  });

  it.each(Object.keys(headers))('refuses a response without %s', (name) => {
    const rest = Object.fromEntries(Object.entries(headers).filter(([key]) => key !== name));
    const result = checkViewerResponse('page', { status: 404, headers: rest }, 404, csp);
    expect(result.ok).toBe(false);
    expect(result.detail).toContain(name);
  });

  it('refuses another status, another CSP, credentials and a server header', () => {
    for (const extra of [
      { 'content-security-policy': `${csp} allow-same-origin` },
      { 'access-control-allow-credentials': 'true' },
      { server: 'Caddy' },
      { 'set-cookie': 'a=b' },
    ]) {
      const response = { status: 200, headers: { ...headers, ...extra } };
      expect(checkViewerResponse('page', response, 200, csp).ok, JSON.stringify(extra)).toBe(false);
    }
    expect(checkViewerResponse('page', { status: 200, headers }, 404, csp).ok).toBe(false);
  });
});

describe('checkNoRequestLog', () => {
  const marker = 'sonde-journal';

  it('accepts logs that name nothing of the request', () => {
    expect(checkNoRequestLog('{"level":"info","msg":"serving"}', marker).ok).toBe(true);
  });

  it('rejects an access log line', () => {
    const line = `{"logger":"http.log.access","request":{"uri":"/v/pdf.html?${marker}"}}`;
    expect(checkNoRequestLog(line, marker).ok).toBe(false);
  });
});

describe('checkCompressed', () => {
  const plain = {
    'content-security-policy': "default-src 'none'",
    etag: '"abc"',
    vary: 'Accept-Encoding',
    'x-content-type-options': 'nosniff',
  };
  const gzipped = { ...plain, 'content-encoding': 'gzip', etag: 'W/"abc"' };

  it('accepts a gzip answer that keeps the headers of the plain one', () => {
    expect(checkCompressed('script', plain, gzipped).ok).toBe(true);
  });

  it.each([
    ['no compression', { ...gzipped, 'content-encoding': undefined }],
    ['zstd, too costly in memory for web', { ...gzipped, 'content-encoding': 'zstd' }],
    ['no Vary', { ...gzipped, vary: undefined }],
    ['no ETag', { ...gzipped, etag: undefined }],
    ['another CSP', { ...gzipped, 'content-security-policy': "default-src 'self'" }],
    ['a lost header', { ...gzipped, 'x-content-type-options': undefined }],
  ])('rejects %s', (_, headers) => {
    expect(checkCompressed('script', plain, headers).ok).toBe(false);
  });
});

// zstd tient des fenêtres de plusieurs Mio par réponse : 48 demandes à la fois tuaient web à 64 Mio.
describe('mainScript', () => {
  it('takes the entry script whatever the names are: Caddy leaves a script under 512 bytes as it is', async () => {
    const { mainScript } = await import('./checks.ts');
    const files = [
      '/srv/assets/aaa-1.js',
      '/srv/assets/main-Ab_9-x.css',
      '/srv/assets/main-Ab_9-x.js',
    ];
    expect(mainScript(files)).toBe('/assets/main-Ab_9-x.js');
    expect(mainScript(['/srv/assets/aaa-1.js'])).toBeUndefined();
  });
});

describe('compression of web', () => {
  it.each(['web.Caddyfile', 'web-content.Caddyfile', 'web-office.Caddyfile'])(
    'never offers zstd (%s)',
    (file) => {
      const text = readFileSync(
        join(import.meta.dirname, '..', '..', 'infra', 'services', 'caddy', file),
        'utf8',
      );
      const directives = [...text.matchAll(/^\s*encode\b.*$/gm)].map((m) => m[0].trim());
      expect(directives).toEqual(file === 'web-office.Caddyfile' ? [] : ['encode gzip']);
    },
  );
});
