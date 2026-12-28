// pnpm images:check [nom…] : contrôle les images locales construites par images:build.
import { spawnSync } from 'node:child_process';
import { request } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
import { ROOT } from '../devstack/dev-env.ts';
import { failedOfficeProbes, officeProbes } from '../devstack/office.ts';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  type CheckResult,
  checkConfigErrorExit,
  checkMissingAsset,
  checkCompressed,
  mainScript,
  checkForbiddenPaths,
  checkNoEnterpriseCode,
  checkSpamRules,
  checkNonRoot,
  checkOfficeSite,
  checkOfficeTemplates,
  checkPdfPassword,
  checkRefusedStart,
  checkRuntimeConfig,
  checkStalwartVersion,
  checkStatus,
  checkViewerResponse,
  checkNoRequestLog,
  checkWebHeaders,
  PDF_ROUND_TRIP,
} from './checks.ts';
import { type ImageSpec, localTag, parseStalwartVersion, selectImages } from './images.ts';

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

/** Pages de visionneuse de l'image web : hors de la racine de la SPA, mêmes interdits. */
const VIEWER_ROOT = '/srv-viewer';

function commonChecks(image: ImageSpec, files: readonly string[]): CheckResult[] {
  const user = docker(['inspect', '-f', '{{.Config.User}}', localTag(image.name)]);
  return [checkNonRoot(user.stdout.trim()), checkForbiddenPaths(files)];
}

/** Fichiers non vides d'un dossier de l'image (`find -size +0` : un fichier vide ne compte pas). */
function listNonEmptyFiles(image: ImageSpec, dir: string): string[] {
  const listing = docker([
    'run',
    '--rm',
    '--network',
    'none',
    '--entrypoint',
    'find',
    localTag(image.name),
    dir,
    '-type',
    'f',
    '-size',
    '+0',
  ]);
  return listing.stdout.split('\n').filter(Boolean);
}

function nodeAppChecks(image: ImageSpec): CheckResult[] {
  return [
    checkConfigErrorExit(docker(['run', '--rm', '--network', 'none', localTag(image.name)])),
    ...(image.name === 'core'
      ? [
          checkOfficeTemplates(listNonEmptyFiles(image, `${image.root}/modules/drive/src/office`)),
          checkPdfPassword(
            docker([
              ...['run', '--rm', '--network', 'none', '--read-only', '--tmpfs', '/tmp'],
              ...['--cap-drop', 'ALL', '--memory', '512m', '--entrypoint', 'node'],
              ...[localTag(image.name), '--input-type=module', '-e', PDF_ROUND_TRIP],
            ]),
          ),
        ]
      : []),
  ];
}

/** Jeton de l'origine de l'émetteur dans le modèle de CSP (apps/web/csp.ts). */
const RUNTIME_ISSUER_TOKEN = '__NEWGATE_OIDC_ORIGIN__';
const RUNTIME_CONTENT_TOKEN = '__NEWGATE_CONTENT_ORIGIN__';
const RUNTIME_OFFICE_TOKEN = '__NEWGATE_OFFICE_ORIGIN__';

/** Configuration de test passée au conteneur web (D-50). */
const WEB_ENV = {
  NEWGATE_OIDC_ISSUER: 'https://auth.example.org/realms/newgate',
  NEWGATE_OIDC_ORIGIN: 'https://auth.example.org',
  NEWGATE_CONTENT_ORIGIN: 'https://content.example.org',
  NEWGATE_APP_ORIGIN: 'https://app.example.org',
  NEWGATE_OFFICE_ORIGIN: 'https://office.example.org',
  NEWGATE_OFFICE_UPSTREAM: '127.0.0.1:9980',
  NEWGATE_OFFICE_RELAY_UPSTREAM: '127.0.0.1:9980',
  NEWGATE_SOURCE_URL: 'https://code.example.org/newgate',
  NEWGATE_WEBMAIL: 'true',
} as const;

/** La CSP attendue : le modèle de apps/web/emit-csp.ts, complété par l'origine de test. */
function expectedWebCsp(): string {
  const result = spawnSync(process.execPath, [join(ROOT, 'apps', 'web', 'emit-csp.ts')], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '' },
  });
  if (result.status !== 0) throw new Error(`emit-csp.ts a échoué : ${result.stderr}`);
  return result.stdout
    .trim()
    .replaceAll(RUNTIME_ISSUER_TOKEN, WEB_ENV.NEWGATE_OIDC_ORIGIN)
    .replaceAll(RUNTIME_CONTENT_TOKEN, WEB_ENV.NEWGATE_CONTENT_ORIGIN)
    .replaceAll(RUNTIME_OFFICE_TOKEN, WEB_ENV.NEWGATE_OFFICE_ORIGIN);
}

async function get(base: string, path: string): Promise<Response> {
  return fetch(new URL(path, base), { redirect: 'manual' });
}

/** La même ressource, simple puis demandée comme un navigateur (zstd compris, qui ne doit pas être choisi). */
async function compressionCheck(base: string, path: string): Promise<CheckResult> {
  const read = async (encoding: string) => {
    const response = await fetch(new URL(path, base), {
      headers: { 'accept-encoding': encoding },
    });
    await response.arrayBuffer();
    return Object.fromEntries(response.headers);
  };
  return checkCompressed(path, await read('identity'), await read('zstd, br, gzip'));
}

/** Adresse sur le poste d'un port publié par un conteneur. */
const published = (id: string, port: number) => ({
  host: '127.0.0.1',
  port: Number(
    docker(['port', id, `${String(port)}/tcp`])
      .stdout.trim()
      .split('\n')[0]
      ?.split(':')
      .pop(),
  ),
});

/**
 * Site de l'éditeur (D-85), port 8081 du conteneur `id` : la liste blanche devant un faux éditeur, qui
 * répond 200 à tout. Collabora pèse 2 Go : le vrai est contrôlé en dev (pnpm dev:infra:check --office).
 */
async function officeSiteChecks(image: ImageSpec, id: string): Promise<CheckResult[]> {
  const target = published(id, 8081);
  const origin = WEB_ENV.NEWGATE_OFFICE_ORIGIN;
  const failed = await failedOfficeProbes(request, target, [
    ...officeProbes('38e5d6ebeb', origin),
    { method: 'GET', path: '/health', expect: 200 },
    { method: 'POST', path: '/health', expect: 404 },
    { method: 'GET', path: '/health', bodyBytes: 100, expect: 404 },
    ...['/health/', '/health?x=1', '/healthz', '/%68ealth'].map(
      (path) => ({ method: 'GET', path, expect: 404 }) as const,
    ),
  ]);
  const base = `http://127.0.0.1:${String(target.port)}`;
  const page = await get(base, '/browser/38e5d6ebeb/cool.html');
  // L'éditeur, servi par le même Caddy : web n'y compresse rien, Collabora s'en charge.
  const asked = await fetch(new URL('/browser/38e5d6ebeb/cool.html', base), {
    headers: { 'accept-encoding': 'zstd, br, gzip' },
  });
  const refused = await get(base, '/hosting/discovery');

  // Sans éditeur : l'interface répond, rien n'écoute sur 8081.
  const env = Object.entries(WEB_ENV)
    .filter(([key]) => !/OFFICE|APP/.test(key))
    .flatMap(([key, value]) => ['-e', `${key}=${value}`]);
  const plain = docker([
    ...['run', '-d', '--rm', '--read-only', '--tmpfs', '/tmp', '--network', 'none'],
    ...env,
    localTag(image.name),
  ]).stdout.trim();
  const listens = (port: number) =>
    docker(['exec', plain, 'nc', '-z', '127.0.0.1', String(port)]).status === 0;
  try {
    for (let attempt = 0; attempt < 50 && !listens(8080); attempt += 1) await sleep(100);
    return [
      { name: 'éditeur : liste blanche', ok: failed.length === 0, detail: failed.join(' ; ') },
      checkOfficeSite(
        Object.fromEntries(page.headers),
        Object.fromEntries(refused.headers),
        WEB_ENV.NEWGATE_APP_ORIGIN,
      ),
      {
        name: 'éditeur : aucune compression ajoutée',
        ok: asked.headers.get('content-encoding') === null,
        detail: `content-encoding ${String(asked.headers.get('content-encoding'))}`,
      },
      {
        name: 'sans éditeur, rien sur le port 8081',
        ok: listens(8080) && !listens(8081),
        detail: `8080 : ${String(listens(8080))}, 8081 : ${String(listens(8081))}`,
      },
      {
        name: "sans origine de l'appli, rien sur le port 8082",
        ok: listens(8080) && !listens(8082),
        detail: `8082 : ${String(listens(8082))}`,
      },
    ];
  } finally {
    docker(['rm', '-f', plain]);
  }
}

/**
 * Pages de visionneuse (D-95), port 8082 du conteneur `id` : /v/ et rien d'autre, chaque réponse avec la CSP
 * de apps/web/viewer-csp.ts, directive `sandbox` comprise. Le port 8080, celui de l'appli, ne les sert pas.
 */
async function viewerSiteChecks(
  id: string,
  webId: string,
  files: readonly string[],
): Promise<CheckResult[]> {
  const emitted = spawnSync(
    process.execPath,
    [join(ROOT, 'apps', 'web', 'emit-csp.ts'), 'viewer'],
    { encoding: 'utf8', env: { PATH: process.env.PATH ?? '' } },
  );
  if (emitted.status !== 0) throw new Error(`emit-csp.ts viewer a échoué : ${emitted.stderr}`);
  const csp = emitted.stdout
    .trim()
    .replaceAll('__NEWGATE_APP_ORIGIN__', WEB_ENV.NEWGATE_APP_ORIGIN)
    .replaceAll(RUNTIME_CONTENT_TOKEN, WEB_ENV.NEWGATE_CONTENT_ORIGIN);
  const base = `http://127.0.0.1:${String(published(id, 8082).port)}`;
  const served = async (path: string, status: number) => {
    const response = await get(base, path);
    return checkViewerResponse(
      `${path} → ${String(status)}`,
      { status: response.status, headers: Object.fromEntries(response.headers) },
      status,
      csp,
    );
  };
  const assets = files
    .filter((file) => file.startsWith(`${VIEWER_ROOT}/assets/`))
    .map((file) => `/v${file.slice(VIEWER_ROOT.length)}`);
  const wanted = [
    /\/pdf\.worker\.min\.mjs$/,
    /\/openjpeg_nowasm_fallback\.js$/,
    /\/pdf-[^/]+\.js$/,
  ];
  const scripts = wanted.map((name) => assets.find((path) => name.test(path)));
  const found: CheckResult[] = [];
  for (const path of ['/v/image.html', '/v/pdf.html', '/v/text.html']) {
    found.push(await served(path, 200));
    const html = await (await get(base, path)).text();
    found.push({
      name: `visionneuse : origine de l'appli écrite dans ${path}`,
      ok:
        html.includes(`content="${WEB_ENV.NEWGATE_APP_ORIGIN}"`) &&
        !html.includes('__NEWGATE_APP_ORIGIN__'),
      detail: 'jeton non remplacé',
    });
  }
  found.push(await compressionCheck(base, scripts[2] ?? '/v/assets/x.js'));
  for (const [index, path] of scripts.entries()) {
    if (path === undefined) {
      found.push({ name: 'visionneuse : script', ok: false, detail: String(wanted[index]) });
      continue;
    }
    found.push(await served(path, 200));
    const type = (await get(base, path)).headers.get('content-type');
    found.push({
      name: `visionneuse : ${path} est un script`,
      ok: type?.startsWith('text/javascript') === true,
      detail: `content-type ${String(type)}`,
    });
  }
  for (const path of [
    '/',
    '/index.html',
    '/api/',
    '/config.json',
    '/d',
    '/v',
    '/v/',
    '/v/absent.html',
    '/v/assets/absent.js',
    '/assets/absent.js',
  ]) {
    found.push(await served(path, 404));
  }
  // Une page servie et une adresse inconnue, reconnaissables : rien ne doit en rester dans le journal.
  const marker = 'sonde-journal-visionneuse';
  await get(base, `/v/pdf.html?${marker}`);
  await get(base, `/${marker}`);
  await sleep(500);
  found.push(checkNoRequestLog(docker(['logs', webId]).output, marker));
  const app = `http://127.0.0.1:${String(published(id, 8080).port)}`;
  for (const path of [
    '/v/pdf.html',
    '/v/image.html',
    '/v/text.html',
    scripts[0] ?? '/v/assets/x.js',
  ]) {
    const response = await get(app, path);
    found.push(checkStatus(`port de l'appli : ${path}`, response.status, 404));
  }
  return found;
}

async function webChecks(image: ImageSpec, files: readonly string[]): Promise<CheckResult[]> {
  // Sans configuration, ou avec une origine qui élargirait la CSP : arrêt avant Caddy.
  const unconfigured = docker(['run', '--rm', '--network', 'none', localTag(image.name)]);
  const injected = docker([
    'run',
    '--rm',
    '--network',
    'none',
    ...Object.entries({
      ...WEB_ENV,
      NEWGATE_OIDC_ORIGIN: 'https://a.example.org; script-src *',
    }).flatMap(([key, value]) => ['-e', `${key}=${value}`]),
    localTag(image.name),
  ]);
  const env = Object.entries(WEB_ENV).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
  // Faux éditeur : le Caddy de la même image, sur la boucle locale que le conteneur web partage.
  const fake = docker([
    ...['run', '-d', '--rm', '-p', '127.0.0.1::8080', '-p', '127.0.0.1::8081'],
    ...['-p', '127.0.0.1::8082'],
    ...['--entrypoint', 'caddy', localTag(image.name)],
    ...['respond', '--listen', '127.0.0.1:9980', '--header', 'Server: faux', 'OK'],
  ]);
  if (fake.status !== 0) return [{ name: 'faux éditeur', ok: false, detail: fake.output }];
  const fakeId = fake.stdout.trim();
  const started = docker([
    'run',
    '-d',
    '--rm',
    '--read-only',
    '--tmpfs',
    '/tmp',
    ...env,
    ...['--network', `container:${fakeId}`],
    localTag(image.name),
  ]);
  if (started.status !== 0) docker(['rm', '-f', fakeId]);
  if (started.status !== 0) return [{ name: 'démarrage', ok: false, detail: started.output }];
  const id = started.stdout.trim();
  try {
    const base = `http://127.0.0.1:${String(published(fakeId, 8080).port)}`;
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
    const expectedCsp = expectedWebCsp();
    const home = await get(base, '/');
    const spaRoute = await get(base, '/une/route/spa');
    const missingAsset = await get(base, '/assets/absent.js');
    const config = await get(base, '/config.json');
    const configBody: unknown = await config.json().catch(() => null);
    const asset = files.find((file) => /^\/srv\/assets\/.+\.js$/.test(file));
    const assetResponse =
      asset === undefined ? undefined : await get(base, asset.slice('/srv'.length));
    return [
      checkRefusedStart('démarrage sans configuration', unconfigured, 'NEWGATE_OIDC_ISSUER'),
      checkRefusedStart('origine OIDC qui élargirait la CSP', injected, 'NEWGATE_OIDC_ORIGIN'),
      checkRuntimeConfig(config.status, Object.fromEntries(config.headers), configBody, {
        oidcIssuer: WEB_ENV.NEWGATE_OIDC_ISSUER,
        oidcClientId: 'newgate-web',
        sourceUrl: WEB_ENV.NEWGATE_SOURCE_URL,
        contentOrigin: WEB_ENV.NEWGATE_CONTENT_ORIGIN,
        webmail: true,
      }),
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
      await compressionCheck(base, mainScript(files) ?? '/assets/x.js'),
      ...(await viewerSiteChecks(fakeId, id, files)),
      ...(await officeSiteChecks(image, fakeId)),
    ];
  } finally {
    docker(['rm', '-f', id, fakeId]);
  }
}

/** Chemin des règles antispam dans l'image (F24), lu par `spamFilterRulesUrl` en `file://`. */
const SPAM_RULES_PATH = '/usr/share/stalwart/spam-filter-rules.json';

/** Stalwart (D-59) : version épinglée, aucun code de licence Enterprise, règles antispam épinglées. */
function stalwartChecks(image: ImageSpec): CheckResult[] {
  const version = parseStalwartVersion(
    readFileSync(join(ROOT, 'infra', 'stalwart', 'VERSION'), 'utf8'),
  );
  const dir = mkdtempSync(join(tmpdir(), 'newgate-stalwart-'));
  const created = docker(['create', localTag(image.name)]);
  const id = created.stdout.trim();
  try {
    const copied = docker(['cp', `${id}:/usr/local/bin/stalwart`, join(dir, 'stalwart')]);
    if (copied.status !== 0)
      return [{ name: 'binaire stalwart', ok: false, detail: copied.output }];
    return [
      checkStalwartVersion(
        docker(['run', '--rm', '--network', 'none', localTag(image.name), '--version']),
        version.STALWART_TAG,
      ),
      checkNoEnterpriseCode(readFileSync(join(dir, 'stalwart')).toString('latin1')),
      checkSpamRules(
        docker(['cp', `${id}:${SPAM_RULES_PATH}`, join(dir, 'rules.json')]).status === 0
          ? readFileSync(join(dir, 'rules.json'))
          : null,
        version.SPAM_RULES_SHA256,
      ),
    ];
  } finally {
    docker(['rm', '-f', id]);
    rmSync(dir, { recursive: true, force: true });
  }
}

let failed = false;
for (const image of selectImages(process.argv.slice(2))) {
  if (docker(['image', 'inspect', localTag(image.name)]).status !== 0) {
    console.error(`image ${localTag(image.name)} absente : lancer pnpm images:build`);
    process.exit(1);
  }
  const files = [
    ...listFiles(image),
    ...(image.name === 'web' ? listFiles({ ...image, root: VIEWER_ROOT }) : []),
  ];
  const specific =
    image.name === 'web'
      ? await webChecks(image, files)
      : image.name === 'stalwart'
        ? stalwartChecks(image)
        : nodeAppChecks(image);
  for (const result of [...commonChecks(image, files), ...specific]) {
    console.log(
      `${result.ok ? '✓' : '✗'} ${image.name} : ${result.name}${result.ok ? '' : ` — ${result.detail}`}`,
    );
    if (!result.ok) failed = true;
  }
}
process.exitCode = failed ? 1 : 0;
