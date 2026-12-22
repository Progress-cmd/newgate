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
const fonts = join(import.meta.dirname, 'viewer/fonts');
const notices = join(import.meta.dirname, '../../THIRD-PARTY-NOTICES.md');

/**
 * Ce que pdf.js charge à l'exécution. Ni WebAssembly, ni moteur de scripts, ni cartes de sources. Les polices
 * Liberation du paquet (1.07.4, GPL v2 sans leurs sources) sont remplacées par les nôtres (2.1.5, OFL-1.1).
 * Les fichiers qui contiennent pdf.js portent un bandeau qui renvoie à sa licence et aux mentions.
 */
function pdfjsAssets(): Plugin {
  const { version } = JSON.parse(readFileSync(join(pdfjs, 'package.json'), 'utf8')) as {
    version: string;
  };
  const all = (dir: string, keep: (name: string) => boolean = () => true) =>
    readdirSync(join(pdfjs, dir))
      .filter(keep)
      .map((name): [string, string] => [`${dir}/${name}`, name]);
  const banner = `/*! Contient pdf.js, Copyright Mozilla Foundation, licence Apache-2.0. Texte et mentions : /v/assets/pdfjs-${version}/ (LICENSE, NOTICES.txt). */\n`;
  return {
    name: 'newgate-pdfjs-assets',
    // Après les greffons de Vite : les feuilles de style sont alors écrites.
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk' || !chunk.moduleIds.some((id) => id.includes('/pdfjs-dist/'))) {
          continue;
        }
        chunk.code = banner + chunk.code;
        for (const name of chunk.viteMetadata?.importedCss ?? []) {
          const css = bundle[name];
          if (css?.type === 'asset') css.source = banner + css.source.toString();
        }
      }
      const emit = (target: string, source: string | Buffer) => {
        this.emitFile({ type: 'asset', fileName: `assets/pdfjs-${version}/${target}`, source });
      };
      // Le build `legacy` : les navigateurs un peu anciens n'ont pas les API récentes qu'attend l'autre.
      const worker = readFileSync(join(pdfjs, 'legacy/build/pdf.worker.min.mjs'), 'utf8');
      emit('pdf.worker.min.mjs', banner + worker);
      emit('NOTICES.txt', readFileSync(notices));
      for (const name of readdirSync(fonts)) {
        if (name !== 'README.md') emit(`standard_fonts/${name}`, readFileSync(join(fonts, name)));
      }
      const files: [string, string][] = [
        ['LICENSE', 'LICENSE'],
        ...['cmaps', 'iccs'].flatMap((dir) =>
          all(dir).map(([source, name]): [string, string] => [source, `${dir}/${name}`]),
        ),
        ...all('standard_fonts', (name) => !/^(LiberationSans-|LICENSE_LIBERATION)/.test(name)).map(
          ([source, name]): [string, string] => [source, `standard_fonts/${name}`],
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
      for (const [source, target] of files) emit(target, readFileSync(join(pdfjs, source)));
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
