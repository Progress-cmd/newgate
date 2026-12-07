// pnpm images:check [nom…] : contrôle les images locales construites par images:build.
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
import { ROOT } from '../devstack/dev-env.ts';
import {
  type CheckResult,
  checkConfigErrorExit,
  checkMissingAsset,
  checkForbiddenPaths,
  checkNonRoot,
  checkStatus,
  checkWebHeaders,
} from './checks.ts';
import { type ImageSpec, localTag, selectImages } from './images.ts';

interface Run {
  status: number | null;
  stdout: string;
  output: string;
}

function docker(args: string[]): Run {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 60_000 });
  return {
    status: result.status,
    stdout: result.stdout,
    output: `${result.stdout}${result.stderr}`,
  };
}

function listFiles(image: ImageSpec): string[] {
  const listing = docker([
    'run',
    '--rm',
    '--network',
    'none',
    '--entrypoint',
    'find',
    localTag(image.name),
    image.root,
  ]);
  return listing.stdout.split('\n').filter(Boolean);
}

function commonChecks(image: ImageSpec, files: readonly string[]): CheckResult[] {
  const user = docker(['inspect', '-f', '{{.Config.User}}', localTag(image.name)]);
  return [checkNonRoot(user.stdout.trim()), checkForbiddenPaths(files)];
}

function nodeAppChecks(image: ImageSpec): CheckResult[] {
  return [checkConfigErrorExit(docker(['run', '--rm', '--network', 'none', localTag(image.name)]))];
}

/** La CSP attendue, calculée par apps/web/emit-csp.ts (la même source que l'image et Vite). */
function expectedWebCsp(image: ImageSpec): string {
  const result = spawnSync(process.execPath, [join(ROOT, 'apps', 'web', 'emit-csp.ts')], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', VITE_OIDC_ISSUER: image.buildArgs.VITE_OIDC_ISSUER ?? '' },
  });
  if (result.status !== 0) throw new Error(`emit-csp.ts a échoué : ${result.stderr}`);
  return result.stdout.trim().slice('NEWGATE_CSP='.length);
}

async function get(base: string, path: string): Promise<Response> {
  return fetch(new URL(path, base), { redirect: 'manual' });
}

async function webChecks(image: ImageSpec, files: readonly string[]): Promise<CheckResult[]> {
  const started = docker(['run', '-d', '--rm', '-p', '127.0.0.1::8080', localTag(image.name)]);
  if (started.status !== 0) return [{ name: 'démarrage', ok: false, detail: started.output }];
  const id = started.stdout.trim();
  try {
    const port = docker(['port', id, '8080/tcp']).stdout.trim().split('\n')[0]?.split(':').pop();
    const base = `http://127.0.0.1:${port ?? ''}`;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (
        await get(base, '/').then(
          () => true,
          () => false,
        )
      )
        break;
      await sleep(100);
    }
    const expectedCsp = expectedWebCsp(image);
    const home = await get(base, '/');
    const spaRoute = await get(base, '/une/route/spa');
    const missingAsset = await get(base, '/assets/absent.js');
    const asset = files.find((file) => /^\/srv\/assets\/.+\.js$/.test(file));
    const assetResponse =
      asset === undefined ? undefined : await get(base, asset.slice('/srv'.length));
    return [
      checkStatus('accueil', home.status, 200),
      checkWebHeaders(Object.fromEntries(home.headers), expectedCsp),
      checkStatus('route de la SPA', spaRoute.status, 200),
      {
        name: 'route de la SPA en HTML',
        ok: spaRoute.headers.get('content-type')?.startsWith('text/html') === true,
        detail: `content-type ${String(spaRoute.headers.get('content-type'))}`,
      },
      checkMissingAsset(missingAsset.status, Object.fromEntries(missingAsset.headers), expectedCsp),
      {
        name: 'ressources /assets immuables',
        ok: assetResponse?.headers.get('cache-control')?.includes('immutable') === true,
        detail:
          asset === undefined
            ? 'aucun script dans /srv/assets'
            : `cache-control ${String(assetResponse?.headers.get('cache-control'))}`,
      },
      {
        name: 'index.html revalidé',
        ok: home.headers.get('cache-control') === 'no-cache',
        detail: `cache-control ${String(home.headers.get('cache-control'))}`,
      },
    ];
  } finally {
    docker(['rm', '-f', id]);
  }
}

let failed = false;
for (const image of selectImages(process.argv.slice(2))) {
  if (docker(['image', 'inspect', localTag(image.name)]).status !== 0) {
    console.error(`image ${localTag(image.name)} absente : lancer pnpm images:build`);
    process.exit(1);
  }
  const files = listFiles(image);
  const specific = image.name === 'web' ? await webChecks(image, files) : nodeAppChecks(image);
  for (const result of [...commonChecks(image, files), ...specific]) {
    console.log(
      `${result.ok ? '✓' : '✗'} ${image.name} : ${result.name}${result.ok ? '' : ` — ${result.detail}`}`,
    );
    if (!result.ok) failed = true;
  }
}
process.exitCode = failed ? 1 : 0;
