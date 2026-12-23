// @vitest-environment node
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { get as httpGet, type IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, preview, type PreviewServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contentSecurityPolicy } from '../csp.ts';

const root = join(import.meta.dirname, '..');
const outDir = mkdtempSync(join(tmpdir(), 'newgate-web-build-'));

/** GET avec un en-tête Host choisi (fetch ne permet pas de le fixer). */
function getWithHost(
  url: string,
  host: string,
): Promise<{ status: number; headers: IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    httpGet(url, { headers: { host } }, (response) => {
      response.resume();
      resolve({ status: response.statusCode ?? 0, headers: response.headers });
    }).on('error', reject);
  });
}

function scripts(html: string): string[] {
  return [...html.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]);
}

describe('production build', () => {
  beforeAll(async () => {
    await build({ root, logLevel: 'silent', build: { outDir, emptyOutDir: true } });
  }, 120_000);

  afterAll(() => {
    rmSync(outDir, { recursive: true, force: true });
  });

  it.each(['index.html', 'silent-renew.html'])('built %s has no inline script', (page) => {
    const html = readFileSync(join(outDir, page), 'utf8');
    const tags = scripts(html);
    expect(tags.length).toBeGreaterThan(0);
    for (const tag of tags) expect(tag).toMatch(/\bsrc="/);
    expect(html).not.toMatch(/<style\b/i);
    expect(html).not.toMatch(/\son[a-z]+=/i);
  });

  it('built files carry no OIDC issuer: it is read at run time (D-50)', () => {
    const files = readdirSync(outDir, { recursive: true, encoding: 'utf8' }).filter((f) =>
      /\.(js|html)$/.test(f),
    );
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(readFileSync(join(outDir, file), 'utf8')).not.toContain('auth.newgate.localhost');
    }
  });

  it('built scripts never compile code at run time (strict CSP, Temporal polyfill included)', () => {
    const scripts = readdirSync(outDir, { recursive: true, encoding: 'utf8' }).filter((f) =>
      f.endsWith('.js'),
    );
    const sources = scripts.map((f) => readFileSync(join(outDir, f), 'utf8'));
    // Le polyfill est bien dans la version construite, dans un morceau chargé à la demande.
    expect(sources.some((source) => source.includes('Temporal'))).toBe(true);
    for (const source of sources) {
      expect(source).not.toMatch(/\beval\s*\(|\bnew\s+Function\s*\(/);
    }
  });

  it('built index.html links to the source page', () => {
    const html = readFileSync(join(outDir, 'index.html'), 'utf8');
    expect(html).toMatch(/<noscript>[\s\S]*href="\/source"[\s\S]*Code source[\s\S]*<\/noscript>/);
    expect(html).toMatch(/<html lang="fr">/);
  });

  describe('preview server', () => {
    let server: PreviewServer;

    beforeAll(async () => {
      server = await preview({
        root,
        logLevel: 'silent',
        build: { outDir },
        preview: { port: 0, strictPort: false },
      });
    });

    afterAll(async () => {
      await server.close();
    });

    it('serves the strict CSP', async () => {
      const url = server.resolvedUrls?.local[0];
      expect(url).toBeDefined();
      const response = await getWithHost(String(url), 'newgate.localhost');
      expect(response.status).toBe(200);
      expect(response.headers['content-security-policy']).toBe(
        contentSecurityPolicy({
          mode: 'strict',
          issuerOrigin: 'https://auth.newgate.localhost',
          contentOrigin: 'https://content.newgate.localhost',
          officeOrigin: 'https://office.newgate.localhost',
        }),
      );
    });

    it('serves /config.json, never cached', async () => {
      const url = new URL('/config.json', String(server.resolvedUrls?.local[0]));
      const response = await fetch(url, { headers: { host: 'newgate.localhost' } });
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual({
        oidcIssuer: 'https://auth.newgate.localhost/realms/newgate',
        oidcClientId: 'newgate-web',
        sourceUrl: '',
        contentOrigin: 'https://content.newgate.localhost',
        webmail: true,
      });
    });

    it('refuses an unknown Host', async () => {
      const url = server.resolvedUrls?.local[0];
      const response = await getWithHost(String(url), 'evil.example');
      expect(response.status).toBe(403);
    });
  });
});
