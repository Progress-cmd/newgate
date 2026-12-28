// Ce que les pages de visionneuse emportent une fois construites (D-95).
// @vitest-environment node
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as corpus from '../../../tools/compat/viewer/build.ts';
import { decoderExport } from '../vite.viewer.config.ts';

const web = join(import.meta.dirname, '..');
const outDir = mkdtempSync(join(tmpdir(), 'newgate-viewer-build-'));
const files = () => readdirSync(outDir, { recursive: true, encoding: 'utf8' });
const read = (file: string) => readFileSync(join(outDir, file), 'utf8');
const code = () => files().filter((f) => /\.(m?js|html|css)$/.test(f));
const { version } = JSON.parse(
  readFileSync(join(web, 'node_modules/pdfjs-dist/package.json'), 'utf8'),
) as { version: string };
const root = `assets/pdfjs-${version}`;

/**
 * Seule exception à « pas d'eval » : core-js, embarqué par le build `legacy` de pdf.js, écrit
 * `… || this || Function('return this')()` pour trouver l'objet global. Dernier terme d'une chaîne `||`, il
 * n'est jamais évalué dans un navigateur, et la CSP le refuserait. Chaîne exacte, nombre exact par fichier.
 */
const EVAL_EXCEPTIONS = [
  { file: /^assets\/pdf-[^/]+\.js$/, text: 'Function(`return this`)', count: 2 },
  { file: /\/pdf\.worker\.min\.mjs$/, text: 'Function("return this")', count: 1 },
];
/** Adresse de la licence de core-js, écrite dans son code : elle n'est jamais demandée. */
const CORE_JS_LICENSE = /https:\/\/github\.com\/zloirock\/core-js(\/blob\/v[\d.]+\/LICENSE)?/g;

/** Tous les modules nommés : `import`, `export … from` et `import()`. */
const specifiers = (source: string): string[] =>
  ts.preProcessFile(source, true, true).importedFiles.map((f) => f.fileName);

/** Adresses présentes dans pdf.js sans jamais être demandées : espaces de noms XML et base d'analyse. */
const INERT_HOSTS = new Set([
  'www.w3.org',
  'ns.adobe.com',
  'www.xfa.org',
  'www.apache.org',
  'www.mozilla.org',
  'example.com',
  'foo.bar',
  // Essais de `URL` faits par core-js, sans requête.
  'a',
  'x',
  // Écrites dans des messages d'erreur, de React et de la mise en forme du Markdown.
  'react.dev',
  'github.com',
]);

describe('viewer build', () => {
  beforeAll(async () => {
    process.env.NEWGATE_VIEWER_RUNTIME = '1';
    // Comme pour l'image : sinon React y serait dans sa version de développement.
    vi.stubEnv('NODE_ENV', 'production');
    await build({
      configFile: join(web, 'vite.viewer.config.ts'),
      logLevel: 'silent',
      build: { outDir, emptyOutDir: true },
    });
  }, 120_000);

  afterAll(() => {
    delete process.env.NEWGATE_VIEWER_RUNTIME;
    vi.unstubAllEnvs();
    rmSync(outDir, { recursive: true, force: true });
  });

  it.each(['image.html', 'pdf.html', 'text.html'])(
    'built %s has no inline script nor style',
    (page) => {
      const html = read(page);
      const tags = [...html.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]);
      expect(tags.length).toBeGreaterThan(0);
      for (const tag of tags) expect(tag).toMatch(/\bsrc="\/v\/assets\//);
      expect(html).not.toMatch(/<style\b|\sstyle=|\son[a-z]+=/i);
      expect(html).toContain('content="__NEWGATE_APP_ORIGIN__"');
    },
  );

  it('has no eval, no OIDC, no storage, no cache, no service worker', () => {
    const scripts = code();
    expect(scripts.length).toBeGreaterThan(4);
    let excepted = 0;
    for (const file of scripts) {
      let source = read(file);
      for (const exception of EVAL_EXCEPTIONS.filter((e) => e.file.test(file))) {
        const parts = source.split(exception.text);
        expect(parts.length - 1, `${file} : ${exception.text}`).toBe(exception.count);
        source = parts.join('');
        excepted += 1;
      }
      expect(source, file).not.toMatch(/\beval\s*\(|\bnew\s+Function\s*\(|\bFunction\s*\(\s*["'`]/);
      expect(source, file).not.toMatch(/oidc/i);
      expect(source, file).not.toMatch(
        /\b(localStorage|sessionStorage|indexedDB|serviceWorker)\b|\bcaches\./,
      );
    }
    expect(excepted).toBe(EVAL_EXCEPTIONS.length);
  });

  it('names no external address', () => {
    for (const file of code()) {
      const source = read(file).replace(CORE_JS_LICENSE, '');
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
    for (const file of [
      'pdf.worker.min.mjs',
      'LICENSE',
      'cmaps/LICENSE',
      'cmaps/Adobe-Japan1-UCS2.bcmap',
      'standard_fonts/LICENSE_FOXIT',
      'standard_fonts/LICENSE_LIBERATION',
      'standard_fonts/LiberationSans-Regular.ttf',
      'iccs/LICENSE',
      'decoders-2/openjpeg_nowasm_fallback.js',
      'decoders-2/openjpeg_nowasm_original.js',
      'decoders-2/jbig2_nowasm_fallback.js',
      'decoders-2/jbig2_nowasm_original.js',
      'decoders-2/guard.js',
      'wasm/LICENSE_OPENJPEG',
      'wasm/LICENSE_JBIG2',
      'images/annotation-note.svg',
    ]) {
      expect(existsSync(join(outDir, root, file)), file).toBe(true);
    }
    // Ni WebAssembly (useWasm: false) ni moteur de scripts des PDF.
    expect(files().filter((f) => /\.wasm$|quickjs|sandbox|\.map$/.test(f))).toEqual([]);
  });

  it('carries our Liberation Sans 2.1.5 (OFL), not the fonts of the package', () => {
    const sha256 = (file: string) =>
      createHash('sha256')
        .update(readFileSync(join(outDir, root, 'standard_fonts', file)))
        .digest('hex');
    expect({
      regular: sha256('LiberationSans-Regular.ttf'),
      bold: sha256('LiberationSans-Bold.ttf'),
      italic: sha256('LiberationSans-Italic.ttf'),
      boldItalic: sha256('LiberationSans-BoldItalic.ttf'),
    }).toEqual({
      regular: '76d04c18ea243f426b7de1f3ad208e927008f961dc5945e5aad352d0dfde8ee8',
      bold: '788abee4c806d660e8aee46689dd8540cd4bb98da03dcc9d171ce3efd99a9173',
      italic: 'e5bae5c4cde31f22142753855f4f8fb86da6ff39955ed3c0a11248b0d16948b0',
      boldItalic: '698da70fc191cc5f33ad4d6d3fe830fe4624b898ea2e3169955928b7c491f1ee',
    });
    expect(read(`${root}/standard_fonts/LICENSE_LIBERATION`)).toContain('SIL OPEN FONT LICENSE');
  });

  it('carries the notices, the same as at the root of the repository', () => {
    const notices = read(`${root}/NOTICES.txt`);
    expect(notices).toBe(readFileSync(join(web, '../../THIRD-PARTY-NOTICES.md'), 'utf8'));
    for (const text of [
      `pdf.js ${version}`,
      'Liberation Sans 2.1.5',
      'core-js',
      'CoreJS Company',
    ]) {
      expect(notices).toContain(text);
    }
    // Chaque fichier de licence cité est livré à côté.
    const cited = [...notices.matchAll(/`((?:[a-z_]+\/)?LICENSE[A-Z0-9_]*)`/g)].map(
      (m) => m[1] ?? '',
    );
    expect(cited.length).toBeGreaterThanOrEqual(9);
    for (const file of cited) expect(existsSync(join(outDir, root, file)), file).toBe(true);
  });

  it('keeps a banner on the files that contain pdf.js', () => {
    const banner = `/*! Contient pdf.js, Copyright Mozilla Foundation, licence Apache-2.0. Texte et mentions : /v/${root}/ (LICENSE, NOTICES.txt). */\n`;
    const bannered = files().filter((f) => /\.(m?js|css)$/.test(f) && read(f).startsWith(banner));
    const kinds = bannered.map((f) => f.replace(/-[\w-]{8}\.(js|css)$/, '.$1')).sort();
    expect(kinds).toEqual(['assets/pdf.css', 'assets/pdf.js', `${root}/pdf.worker.min.mjs`]);
  });

  it('carries the licences of the other packages, and says where', () => {
    const [licences = ''] = files().filter((f) => /^assets\/licences-[\w-]+\.txt$/.test(f));
    const text = read(licences);
    for (const name of [
      'react 19',
      'react-dom 19',
      'react-markdown 10',
      'remark-gfm 4',
      'micromark 4',
    ])
      expect(text).toContain(`${name}.`);
    expect(text).toContain('Permission is hereby granted');
    const banner = `/*! Composants tiers, textes de leurs licences : /v/${licences} */\n`;
    const bannered = files().filter((f) => f.endsWith('.js') && read(f).startsWith(banner));
    expect(bannered.map((f) => f.replace(/-[\w-]{8}\.js$/, ''))).toEqual(['assets/markdown']);
  });

  it('loads the formatting of Markdown only when asked', () => {
    const [page = ''] = files().filter((f) => /^assets\/text-[\w-]+\.js$/.test(f));
    expect(read(page).length).toBeLessThan(10_000);
    expect(read('text.html')).not.toContain('markdown-');
  });

  it('sees every way of naming a module', () => {
    const source = [
      "import a from './a.ts';",
      "export * from '../../src/b';",
      "export { c } from '@newgate/ui';",
      "const d = await import('oidc-client-ts');",
    ].join('\n');
    expect(specifiers(source)).toEqual(['./a.ts', '../../src/b', '@newgate/ui', 'oidc-client-ts']);
  });

  it('shares no code with the app', () => {
    const sources = readdirSync(join(import.meta.dirname, 'src'))
      .filter((f) => /\.tsx?$/.test(f) && !f.includes('test'))
      .map((f) => readFileSync(join(import.meta.dirname, 'src', f), 'utf8'));
    expect(sources.length).toBeGreaterThan(5);
    for (const source of sources) {
      for (const from of specifiers(source)) {
        expect(from).toMatch(/^(\.\/|pdfjs-dist|react(-dom|-markdown)?(\/client)?$|remark-gfm$)/);
      }
    }
  });

  // AV87 : les décodeurs de pdf.js, sans un octet changé, derrière une enveloppe qui lit la taille du flux.
  it('wraps the decoders of pdf.js without changing them', () => {
    for (const name of ['openjpeg', 'jbig2']) {
      expect(read(`${root}/decoders-2/${name}_nowasm_original.js`), name).toBe(
        readFileSync(join(web, `node_modules/pdfjs-dist/wasm/${name}_nowasm_fallback.js`), 'utf8'),
      );
      expect(read(`${root}/decoders-2/${name}_nowasm_fallback.js`)).toContain(
        `from './${name}_nowasm_original.js'`,
      );
    }
    expect(files().filter((f) => /(^|\/)wasm\/.*\.js$/.test(f))).toEqual([]);
  });

  // Ces fichiers sont servis comme immuables sous un nom qui ne porte que la version de pdf.js : s'ils changent,
  // le répertoire (`decoders-2`) doit changer de numéro, puis cette empreinte.
  it('keeps the wrappers under a directory renamed whenever they change', () => {
    const hash = createHash('sha256');
    for (const name of ['guard', 'openjpeg_nowasm_fallback', 'jbig2_nowasm_fallback']) {
      hash.update(readFileSync(join(outDir, root, `decoders-2/${name}.js`)));
    }
    expect(hash.digest('hex')).toBe(
      '95fcede310f331a4cfbc24b942a3f4d97f71215340fcaf690a82250725b9c6fe',
    );
  });

  it('fails the build if the worker of pdf.js calls its decoders otherwise', () => {
    expect(decoderExport('t._jp2_decode=e.m;m=e.i;', '_jp2_decode')).toBe('m');
    expect(() => decoderExport('t._jp2_decode=A(1);', '_jp2_decode')).toThrow(/_jp2_decode/);
    expect(() => decoderExport('a._jp2_decode=e.m;b._jp2_decode=f.n;', '_jp2_decode')).toThrow();
  });

  describe('the built decoders, run by pdf.js', () => {
    const REMOVED = 'Warning: Image exceeded maximum allowed size and was removed.';

    /** Décode chaque page d'un document du corpus : tailles des images produites et avertissements. */
    async function decode(name: string) {
      const lib = (file: string) =>
        pathToFileURL(join(web, 'node_modules/pdfjs-dist/legacy/build', file)).href;
      const pdfjs = (await import(
        /* @vite-ignore */ lib('pdf.mjs')
      )) as typeof import('pdfjs-dist');
      pdfjs.GlobalWorkerOptions.workerSrc = lib('pdf.worker.min.mjs');
      const warnings: unknown[] = [];
      for (const method of ['warn', 'log'] as const) {
        vi.spyOn(console, method).mockImplementation((...args) => void warnings.push(args[0]));
      }
      const data = corpus.CORPUS[name]?.();
      if (!data) throw new Error(name);
      const task = pdfjs.getDocument({
        data: new Uint8Array(data),
        useWasm: false,
        wasmUrl: `${join(outDir, root, 'decoders-2')}/`,
        maxImageSize: 40_000_000,
      });
      const document = await task.promise;
      const sizes: string[] = [];
      for (let number = 1; number <= document.numPages; number += 1) {
        const page = await document.getPage(number);
        const operators = await page.getOperatorList();
        const ids = operators.fnArray.flatMap((fn, i) =>
          fn === pdfjs.OPS.dependency ? (operators.argsArray[i] as string[]) : [],
        );
        for (const id of ids) {
          const image = await new Promise<{ width: number; height: number } | null>((resolve) => {
            (id.startsWith('g_') ? page.commonObjs : page.objs).get(id, resolve);
          });
          sizes.push(image ? `${String(image.width)}x${String(image.height)}` : 'none');
        }
      }
      await task.destroy();
      vi.restoreAllMocks();
      return { sizes, warnings };
    }

    it.each([
      'jpeg2000-dictionnaire-menteur.pdf',
      'jpeg2000-masque.pdf',
      'jbig2-region-menteuse.pdf',
    ])(
      'does not decode the hidden large image of %s, and says so',
      async (name) => {
        const { sizes, warnings } = await decode(name);
        expect(warnings).toContain(REMOVED);
        expect(sizes.filter((size) => size !== 'none')).toEqual([]);
      },
      30_000,
    );

    // Une image qui ne sort pas se dit toujours : la page reconnaît ces avertissements.
    it.each([
      [
        'jbig2-longueur-inconnue.pdf',
        /^Warning: Image could not be checked and was not decoded\.$/,
      ],
      ['image-abimee.pdf', /^Warning: Unable to decode image /],
    ])(
      'warns for %s',
      async (name, expected) => {
        const { sizes, warnings } = await decode(name);
        expect(sizes).toEqual(['none']);
        expect(warnings).toContainEqual(expect.stringMatching(expected));
      },
      30_000,
    );

    it('still decodes the images under the limit', async () => {
      const book = await decode('livre-jpeg2000-300ppp.pdf');
      expect(book.warnings).not.toContain(REMOVED);
      expect(book.sizes).toHaveLength(6);
      // pdf.js réduit à l'écran les images très grandes : seule leur présence compte.
      expect(book.sizes).not.toContain('none');
      const small = await decode('jpeg2000.pdf');
      expect(small.warnings).not.toContain(REMOVED);
      expect(small.sizes).not.toContain('none');
    }, 60_000);
  });
});
