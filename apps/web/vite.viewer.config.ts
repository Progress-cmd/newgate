// Pages de visionneuse (D-95) : entrée Vite à part, sans code de l'appli, construite dans dist-viewer et servie
// sous /v/ de l'origine de contenu.
//
// L'origine de l'appli, seule destinataire des messages des pages :
//   NEWGATE_VIEWER_RUNTIME=1 (image web) : le jeton reste, remplacé au démarrage (D-50) ;
//   sinon : l'hôte de la pile de développement.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { defineConfig, type Plugin } from 'vite';
import { RUNTIME_APP_ORIGIN } from './viewer-csp.ts';

const pdfjs = join(import.meta.dirname, 'node_modules/pdfjs-dist');
const fonts = join(import.meta.dirname, 'viewer/fonts');
const notices = join(import.meta.dirname, '../../THIRD-PARTY-NOTICES.md');
const guard = join(import.meta.dirname, 'viewer/decoders/guard.ts');

/** Décodeurs que la page enveloppe (AV87) : module de pdf.js, fonction qui le contrôle, appel contrôlé. */
const DECODERS = [
  ['openjpeg', 'guardJpx', '_jp2_decode'],
  ['jbig2', 'guardJbig2', '_jbig2_decode'],
] as const;

/**
 * Nom court sous lequel le worker de pdf.js appelle `call` sur un décodeur. La construction casse s'il ne
 * l'appelle plus sous cette forme : l'enveloppe ne contrôlerait plus rien.
 */
export function decoderExport(worker: string, call: string): string {
  const found = [...worker.matchAll(new RegExp(`\\.${call}=\\w+\\.(\\w+);`, 'g'))];
  const name = found.length === 1 ? found[0]?.[1] : undefined;
  if (!name)
    throw new Error(`pdf.js no longer assigns ${call} as expected: update the decoder guard`);
  return name;
}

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
        // Licences des décodeurs.
        ...all('wasm', (name) => name.startsWith('LICENSE_') && !name.includes('QUICKJS')).map(
          ([source, name]): [string, string] => [source, `wasm/${name}`],
        ),
        ...all('web/images', (name) => name.startsWith('annotation-')).map(
          ([source, name]): [string, string] => [source, `images/${name}`],
        ),
      ];
      for (const [source, target] of files) emit(target, readFileSync(join(pdfjs, source)));
      // Décodeurs en JavaScript (useWasm: false) : le fichier de pdf.js tel quel sous un autre nom, et sous
      // le sien une enveloppe qui lit la taille du flux. Le répertoire est numéroté (viewer/src/pdf.ts).
      const { outputText } = ts.transpileModule(readFileSync(guard, 'utf8'), {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      });
      emit('decoders-2/guard.js', outputText);
      for (const [name, wrap, call] of DECODERS) {
        const original = `${name}_nowasm_original.js`;
        emit(
          `decoders-2/${original}`,
          readFileSync(join(pdfjs, `wasm/${name}_nowasm_fallback.js`)),
        );
        emit(
          `decoders-2/${name}_nowasm_fallback.js`,
          `import instantiate from './${original}';\n` +
            `import { ${wrap} } from './guard.js';\n` +
            `export default ${wrap}(instantiate, '${decoderExport(worker, call)}');\n`,
        );
      }
    },
  };
}

/** Paquet d'un module : son dossier et son nom, ou null pour un fichier de NewGate. */
function packageOf(id: string): { dir: string; name: string } | null {
  const found = /^\0?(.*\/node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(id);
  return found?.[1] === undefined || found[2] === undefined
    ? null
    : { dir: found[1], name: found[2] };
}

/**
 * Licences des paquets embarqués, hors pdf.js qui a les siennes : leurs textes dans un fichier, annoncé en tête de
 * chaque script qui en contient. La construction casse si l'un d'eux n'a pas de texte.
 */
function licences(): Plugin {
  return {
    name: 'newgate-viewer-licences',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const texts = new Map<string, string>();
      const carriers = Object.values(bundle).flatMap((chunk) => {
        if (chunk.type !== 'chunk') return [];
        const packages = chunk.moduleIds
          .map(packageOf)
          .filter((found) => found !== null && found.name !== 'pdfjs-dist');
        for (const found of packages) {
          if (found === null || texts.has(found.name)) continue;
          const file = readdirSync(found.dir).find((name) => /^licen[cs]e(\.\w+)?$/i.test(name));
          if (file === undefined) throw new Error(`no licence text in ${found.name}`);
          const { version } = JSON.parse(readFileSync(join(found.dir, 'package.json'), 'utf8')) as {
            version: string;
          };
          const text = readFileSync(join(found.dir, file), 'utf8').trim();
          texts.set(found.name, `${found.name} ${version}\n\n${text}\n`);
        }
        return packages.length > 0 ? [chunk] : [];
      });
      if (carriers.length === 0) return;
      const source = [...texts.keys()]
        .sort()
        .map((name) => texts.get(name))
        .join(`\n${'-'.repeat(80)}\n\n`);
      const reference = this.emitFile({ type: 'asset', name: 'licences.txt', source });
      const banner = `/*! Composants tiers, textes de leurs licences : /v/${this.getFileName(reference)} */\n`;
      for (const chunk of carriers) chunk.code = banner + chunk.code;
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
  plugins: [appOrigin(), pdfjsAssets(), licences()],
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
        text: join(import.meta.dirname, 'viewer/text.html'),
      },
    },
  },
});
