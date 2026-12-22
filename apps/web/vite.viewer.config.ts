// Pages de visionneuse (D-95) : entrée Vite à part, sans code de l'appli, construite dans dist-viewer et servie
// sous /v/ de l'origine de contenu.
//
// L'origine de l'appli, seule destinataire des messages des pages :
//   NEWGATE_VIEWER_RUNTIME=1 (image web) : le jeton reste, remplacé au démarrage (D-50) ;
//   sinon : l'hôte de la pile de développement.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { RUNTIME_APP_ORIGIN } from './viewer-csp.ts';

const pdfjs = join(import.meta.dirname, 'node_modules/pdfjs-dist');

/** Ce que pdf.js charge à l'exécution. Ni WebAssembly, ni moteur de scripts, ni cartes de sources. */
function pdfjsAssets(): Plugin {
  const { version } = JSON.parse(readFileSync(join(pdfjs, 'package.json'), 'utf8')) as {
    version: string;
  };
  const all = (dir: string, keep: (name: string) => boolean = () => true) =>
    readdirSync(join(pdfjs, dir))
      .filter(keep)
      .map((name): [string, string] => [`${dir}/${name}`, name]);
  return {
    name: 'newgate-pdfjs-assets',
    generateBundle() {
      const files: [string, string][] = [
        ['build/pdf.worker.min.mjs', 'pdf.worker.min.mjs'],
        ['LICENSE', 'LICENSE'],
        ...['cmaps', 'standard_fonts', 'iccs'].flatMap((dir) =>
          all(dir).map(([source, name]): [string, string] => [source, `${dir}/${name}`]),
        ),
        // Décodeurs en JavaScript (useWasm: false) et leurs licences.
        ...all(
          'wasm',
          (name) =>
            name.endsWith('_nowasm_fallback.js') ||
            (name.startsWith('LICENSE_') && !name.includes('QUICKJS')),
        ).map(([source, name]): [string, string] => [source, `wasm/${name}`]),
        ...all('web/images', (name) => name.startsWith('annotation-')).map(
          ([source, name]): [string, string] => [source, `images/${name}`],
        ),
      ];
      for (const [source, target] of files) {
        this.emitFile({
          type: 'asset',
          fileName: `assets/pdfjs-${version}/${target}`,
          source: readFileSync(join(pdfjs, source)),
        });
      }
    },
  };
}

function appOrigin(): Plugin {
  const port = process.env.NEWGATE_HTTPS_PORT ?? '443';
  const origin =
    process.env.NEWGATE_VIEWER_RUNTIME === '1'
      ? RUNTIME_APP_ORIGIN
      : `https://newgate.localhost${port === '443' ? '' : `:${port}`}`;
  return {
    name: 'newgate-viewer-app-origin',
    transformIndexHtml: (html) => html.replaceAll(RUNTIME_APP_ORIGIN, origin),
  };
}

export default defineConfig({
  root: join(import.meta.dirname, 'viewer'),
  base: '/v/',
  publicDir: false,
  plugins: [appOrigin(), pdfjsAssets()],
  build: {
    outDir: join(import.meta.dirname, 'dist-viewer'),
    emptyOutDir: true,
    // Tout en fichiers : la CSP n'admet `data:` que pour les images.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    chunkSizeWarningLimit: 1024,
    rolldownOptions: {
      input: {
        image: join(import.meta.dirname, 'viewer/image.html'),
        pdf: join(import.meta.dirname, 'viewer/pdf.html'),
      },
    },
  },
});
