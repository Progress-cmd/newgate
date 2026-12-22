// Ce que les pages de visionneuse emportent une fois construites (D-95).
// @vitest-environment node
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const web = join(import.meta.dirname, '..');
const outDir = mkdtempSync(join(tmpdir(), 'newgate-viewer-build-'));
const files = () => readdirSync(outDir, { recursive: true, encoding: 'utf8' });
const read = (file: string) => readFileSync(join(outDir, file), 'utf8');
const code = () => files().filter((f) => /\.(m?js|html|css)$/.test(f));

/** Adresses présentes dans pdf.js sans jamais être demandées : espaces de noms XML et base d'analyse. */
const INERT_HOSTS = new Set([
  'www.w3.org',
  'ns.adobe.com',
  'www.xfa.org',
  'www.apache.org',
  'www.mozilla.org',
  'example.com',
  'foo.bar',
]);

describe('viewer build', () => {
  beforeAll(async () => {
    process.env.NEWGATE_VIEWER_RUNTIME = '1';
    await build({
      configFile: join(web, 'vite.viewer.config.ts'),
      logLevel: 'silent',
      build: { outDir, emptyOutDir: true },
    });
  }, 120_000);

  afterAll(() => {
    delete process.env.NEWGATE_VIEWER_RUNTIME;
    rmSync(outDir, { recursive: true, force: true });
  });

  it.each(['image.html', 'pdf.html'])('built %s has no inline script nor style', (page) => {
    const html = read(page);
    const tags = [...html.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]);
    expect(tags.length).toBeGreaterThan(0);
    for (const tag of tags) expect(tag).toMatch(/\bsrc="\/v\/assets\//);
    expect(html).not.toMatch(/<style\b|\sstyle=|\son[a-z]+=/i);
    expect(html).toContain('content="__NEWGATE_APP_ORIGIN__"');
  });

  it('has no eval, no OIDC, no storage, no cache, no service worker', () => {
    const scripts = code();
    expect(scripts.length).toBeGreaterThan(4);
    for (const file of scripts) {
      const source = read(file);
      expect(source, file).not.toMatch(/\beval\s*\(|\bnew\s+Function\s*\(|\bFunction\s*\(\s*["']/);
      expect(source, file).not.toMatch(/oidc/i);
      expect(source, file).not.toMatch(
        /\b(localStorage|sessionStorage|indexedDB|serviceWorker)\b|\bcaches\./,
      );
    }
  });

  it('names no external address', () => {
    for (const file of code()) {
      const source = read(file);
      // Les commentaires de licence citent des adresses : ils ne demandent rien.
      const hosts = [...source.matchAll(/https?:\/\/([a-zA-Z0-9.-]+)/g)].map((m) => m[1] ?? '');
      expect(
        hosts.filter((h) => !INERT_HOSTS.has(h)),
        file,
      ).toEqual([]);
      if (/\.(html|css)$/.test(file))
        expect(source, file).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
    }
  });

  it('carries the worker, the maps and the fonts of pdf.js, with their licences', () => {
    const version = (
      JSON.parse(readFileSync(join(web, 'node_modules/pdfjs-dist/package.json'), 'utf8')) as {
        version: string;
      }
    ).version;
    const root = `assets/pdfjs-${version}`;
    for (const file of [
      'pdf.worker.min.mjs',
      'LICENSE',
      'cmaps/LICENSE',
      'cmaps/Adobe-Japan1-UCS2.bcmap',
      'standard_fonts/LICENSE_FOXIT',
      'standard_fonts/LICENSE_LIBERATION',
      'standard_fonts/LiberationSans-Regular.ttf',
      'iccs/LICENSE',
      'wasm/openjpeg_nowasm_fallback.js',
      'wasm/jbig2_nowasm_fallback.js',
      'wasm/LICENSE_OPENJPEG',
      'wasm/LICENSE_JBIG2',
      'images/annotation-note.svg',
    ]) {
      expect(existsSync(join(outDir, root, file)), file).toBe(true);
    }
    // Ni WebAssembly (useWasm: false) ni moteur de scripts des PDF.
    expect(files().filter((f) => /\.wasm$|quickjs|sandbox|\.map$/.test(f))).toEqual([]);
  });

  it('shares no code with the app', () => {
    const sources = readdirSync(join(import.meta.dirname, 'src'))
      .filter((f) => f.endsWith('.ts') && !f.includes('test'))
      .map((f) => readFileSync(join(import.meta.dirname, 'src', f), 'utf8'));
    expect(sources.length).toBeGreaterThan(5);
    for (const source of sources) {
      for (const [, from = ''] of source.matchAll(/^import\s[^'"]*['"]([^'"]+)['"]/gm)) {
        expect(from).toMatch(/^(\.\/|pdfjs-dist)/);
      }
    }
  });
});
