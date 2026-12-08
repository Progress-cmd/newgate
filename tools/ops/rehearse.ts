// pnpm ops:rehearse : répétition de restauration (tâche 7). Sur une machine avec Docker, déploie la
// stack rendue comme sur le serveur (dossier temporaire au lieu de /srv, registre local, Traefik de
// répétition), crée 2 tenants et 40 fichiers par l'API, efface un contenu directement dans SeaweedFS,
// sauvegarde comme le serveur (pg_dumpall + restic), efface tout, restaure, redéploie, puis vérifie :
// verify-storage signale ce seul contenu manquant, l'API répond et la liste des fichiers d'Alice est
// identique. Résumé (mémoire au repos comprise) sur la sortie standard et dans $GITHUB_STEP_SUMMARY.
//
// NEWGATE_REHEARSAL_SKIP_BUILD=1 : images newgate-*:local déjà construites.
// NEWGATE_REHEARSAL_KEEP=1 : ne rien arrêter ni effacer à la fin (diagnostic).
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localTag } from '../images/images.ts';
import {
  FILES,
  memorySummary,
  type Owner,
  parseMemUsage,
  parseVerifyStorage,
  REGISTRY_PORT,
  REHEARSAL_HOSTS,
  REHEARSAL_IMAGES,
  rehearsalInstance,
  type StorageIssue,
  TRAEFIK_PORT,
} from './rehearsal/scenario.ts';
import { loadTemplates, type NewgateImage, renderStack } from './stack/render.ts';

const REPO = join(import.meta.dirname, '..', '..');
const TRAEFIK_COMPOSE = join(REPO, 'infra', 'stack', 'rehearsal', 'traefik.yml');
const REGISTRY_IMAGE =
  'registry:3.0.0@sha256:6c5666b861f3505b116bb9aa9b25175e71210414bd010d92035ff64018f9457e';
const RESTIC_IMAGE =
  'restic/restic:0.19.1@sha256:136600b6ff6843d61d355f7f71f460a166429f35de6fd11b568fece3c9a4d510';
const REGISTRY_CONTAINER = 'newgate-rehearsal-registry';
const ORGS: Record<Owner, { alias: string; name: string }> = {
  alice: { alias: 'alpha', name: 'Alpha' },
  bob: { alias: 'beta', name: 'Beta' },
};

const keep = process.env.NEWGATE_REHEARSAL_KEEP === '1';
const skipBuild = process.env.NEWGATE_REHEARSAL_SKIP_BUILD === '1';

class RehearsalError extends Error {}

function step(title: string): void {
  console.log(`\n=== ${title}`);
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

// Sorties nulles à l'exécution quand elles sont héritées (stdio inherit), malgré le type.
const text = (output: string | null): string => output ?? '';

/** Commande sans shell ; sortie affichée sauf `capture`, échec fatal sauf `allowFail`. */
function run(
  command: string,
  args: readonly string[],
  opts: {
    cwd?: string;
    input?: string;
    capture?: boolean;
    allowFail?: boolean;
    env?: NodeJS.ProcessEnv;
  } = {},
): Run {
  const result: SpawnSyncReturns<string> = spawnSync(command, args, {
    cwd: opts.cwd ?? REPO,
    input: opts.input,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ...opts.env },
    stdio:
      opts.capture === true || opts.input !== undefined ? 'pipe' : ['ignore', 'inherit', 'inherit'],
  });
  if (result.error !== undefined) throw result.error;
  const out: Run = {
    status: result.status,
    stdout: text(result.stdout),
    stderr: text(result.stderr),
  };
  if (out.status !== 0 && opts.allowFail !== true) {
    throw new RehearsalError(
      `${command} ${args.join(' ')} : code ${String(out.status)}\n${out.stdout.slice(-2000)}\n${out.stderr.slice(-4000)}`,
    );
  }
  return out;
}

// ---------------------------------------------------------------- HTTP, par le Traefik de répétition

interface Response {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

function https(
  host: string,
  method: string,
  path: string,
  opts: { headers?: Record<string, string>; body?: Buffer | string } = {},
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const body = typeof opts.body === 'string' ? Buffer.from(opts.body) : opts.body;
    const req = httpsRequest(
      // Boucle locale vers le Traefik de répétition, qui n'a qu'un certificat auto-signé.
      // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification
      {
        host: '127.0.0.1',
        port: TRAEFIK_PORT,
        servername: host,
        method,
        path,
        rejectUnauthorized: false,
        headers: {
          host,
          ...(body === undefined ? {} : { 'content-length': String(body.length) }),
          ...opts.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

async function getToken(username: string, password: string): Promise<string> {
  const res = await https(
    REHEARSAL_HOSTS.auth,
    'POST',
    '/realms/newgate/protocol/openid-connect/token',
    {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'password',
        client_id: 'newgate-web',
        scope: 'openid',
        username,
        password,
      }).toString(),
    },
  );
  if (res.status !== 200) {
    throw new RehearsalError(`jeton de ${username} : ${String(res.status)} ${res.body.toString()}`);
  }
  return (JSON.parse(res.body.toString()) as { access_token: string }).access_token;
}

/** Appel de l'API par Traefik, en respectant Retry-After (limites de débit). */
async function api(
  token: string,
  method: string,
  path: string,
  body?: unknown,
  raw?: Buffer,
): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
    };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (raw !== undefined) headers['content-type'] = 'application/octet-stream';
    const res = await https(REHEARSAL_HOSTS.app, method, `/api/v1${path}`, {
      headers,
      ...(body !== undefined
        ? { body: JSON.stringify(body) }
        : raw !== undefined
          ? { body: raw }
          : {}),
    });
    if (res.status === 429 && attempt < 10) {
      const wait = Number(res.headers['retry-after'] ?? '1');
      await new Promise((r) => setTimeout(r, (Number.isFinite(wait) ? wait : 1) * 1000));
      continue;
    }
    if (res.status >= 300) {
      throw new RehearsalError(`${method} ${path} : ${String(res.status)} ${res.body.toString()}`);
    }
    return res.body.length === 0 ? undefined : JSON.parse(res.body.toString());
  }
}

interface Node {
  nodeId: string;
  name: string;
  sizeBytes: number;
}

async function rootId(token: string): Promise<string> {
  return ((await api(token, 'GET', '/drive/root')) as Node).nodeId;
}

/** Fichiers du dossier racine, triés : id, nom, taille. */
async function listing(token: string): Promise<string[]> {
  const root = await rootId(token);
  const lines: string[] = [];
  let cursor: string | null = null;
  do {
    const query: string = cursor === null ? '' : `?cursor=${encodeURIComponent(cursor)}`;
    const page = (await api(token, 'GET', `/drive/nodes/${root}/children${query}`)) as {
      items: Node[];
      next: string | null;
    };
    for (const item of page.items)
      lines.push(`${item.nodeId}\t${item.name}\t${String(item.sizeBytes)}`);
    cursor = page.next;
  } while (cursor !== null);
  return lines.sort();
}

// ---------------------------------------------------------------- étapes

interface Context {
  root: string;
  stack: string;
  data: string;
  secrets: string;
  backup: string;
  commit: string;
  userPassword: string;
  resticPassword: string;
  summary: string[];
}

function compose(
  ctx: Context,
  args: readonly string[],
  opts: { capture?: boolean; allowFail?: boolean; input?: string } = {},
): Run {
  return run('docker', ['compose', ...args], { cwd: ctx.stack, ...opts });
}

function admin(ctx: Context, args: readonly string[], allowFail = false): Run {
  return compose(ctx, ['run', '--rm', '-T', 'admin', ...args], { capture: true, allowFail });
}

/** 1. Images construites, poussées dans le registre local : empreintes comme celles de la CI. */
function publishLocalImages(ctx: Context): Record<NewgateImage, string> {
  step('images locales');
  if (!skipBuild) run('pnpm', ['images:build']);
  run('docker', ['rm', '-f', REGISTRY_CONTAINER], { capture: true, allowFail: true });
  run('docker', [
    'run',
    '-d',
    '--name',
    REGISTRY_CONTAINER,
    '-p',
    `127.0.0.1:${String(REGISTRY_PORT)}:5000`,
    REGISTRY_IMAGE,
  ]);
  const digests = {} as Record<NewgateImage, string>;
  for (const name of REHEARSAL_IMAGES) {
    const repo = `localhost:${String(REGISTRY_PORT)}/rehearsal/newgate-${name}`;
    run('docker', ['tag', localTag(name), `${repo}:sha-${ctx.commit}`]);
    run('docker', ['push', '-q', `${repo}:sha-${ctx.commit}`], { capture: true });
    const repoDigests = run(
      'docker',
      ['image', 'inspect', '--format', '{{join .RepoDigests "\\n"}}', `${repo}:sha-${ctx.commit}`],
      { capture: true },
    ).stdout;
    const digest = repoDigests
      .split('\n')
      .find((d) => d.startsWith(`${repo}@`))
      ?.slice(repo.length + 1);
    if (digest === undefined) throw new RehearsalError(`empreinte introuvable pour ${repo}`);
    digests[name] = digest;
  }
  return digests;
}

/** 2. Stack rendue, dossiers de données, Traefik, secrets ; 3. deploy.sh. */
function deployFresh(ctx: Context, digests: Record<NewgateImage, string>): void {
  step('rendu de la stack');
  const uid = process.getuid?.() ?? 1000;
  const gid = process.getgid?.() ?? 1000;
  const instance = rehearsalInstance({ root: ctx.root, uid, gid });
  const files = renderStack(
    instance,
    { commit: ctx.commit, digests },
    new Date().toISOString().slice(0, 10),
    loadTemplates(),
  );
  mkdirSync(ctx.stack, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(ctx.stack, name), content);
    if (name.endsWith('.sh')) chmodSync(join(ctx.stack, name), 0o755);
  }
  makeDataDirs(ctx);

  step('Traefik de répétition');
  run('docker', ['compose', '-f', TRAEFIK_COMPOSE, 'up', '-d', '--wait']);

  step('secrets.sh');
  run('sh', [join(ctx.stack, 'secrets.sh')], { env: { NEWGATE_SECRETS_SKIP_CHOWN: '1' } });

  step('deploy.sh');
  run('sh', [join(ctx.stack, 'deploy.sh')], { cwd: ctx.stack });
}

function makeDataDirs(ctx: Context): void {
  for (const dir of ['postgres', 'seaweedfs']) {
    mkdirSync(join(ctx.data, dir), { recursive: true });
    chmodSync(join(ctx.data, dir), 0o700);
  }
}

/** 4. Organisations et membres par la procédure du README (admin temporaire), puis tenants. */
function createTenants(ctx: Context): void {
  step('Keycloak : organisations et membres (README, étape 4)');
  const members = (Object.entries(ORGS) as [Owner, { alias: string; name: string }][])
    .map(([user, org]) => `${org.alias} ${user}`)
    .join('\n');
  const script = `set -eu
KC=/opt/keycloak/bin/kcadm.sh
export TMP_ADMIN=tmp-admin TMP_PW="$(head -c 24 /dev/urandom | base64)"
/opt/keycloak/bin/kc.sh bootstrap-admin user --username:env TMP_ADMIN --password:env TMP_PW
$KC config credentials --server http://newgate-keycloak:8080 --realm master --user "$TMP_ADMIN" --password "$TMP_PW"
printf '%s\\n' '${members.replaceAll('\n', "' '")}' | while read -r ALIAS LOGIN; do
  # Ni le nom ni le domaine ne contiennent l'alias : create-tenant le trouve quand même.
  ORG=$($KC create organizations -r newgate -i -s name="Organisation de $LOGIN" -s alias="$ALIAS" -s "domains=[{\\"name\\":\\"$LOGIN.rehearsal.test\\"}]")
  $KC create users -r newgate -s username="$LOGIN" -s email="$LOGIN@$LOGIN.rehearsal.test" -s firstName="$LOGIN" -s lastName=Rehearsal -s enabled=true -s emailVerified=true
  $KC set-password -r newgate --username "$LOGIN" --new-password "$USER_PW"
  MEMBER=$($KC get users -r newgate -q username="$LOGIN" -q exact=true --fields id --format csv --noquotes)
  # Répétition seulement : ni second facteur ni navigateur, jetons par mot de passe.
  $KC update "users/$MEMBER" -r newgate -s 'requiredActions=[]'
  $KC create "organizations/$ORG/members" -r newgate -b "\\"$MEMBER\\""
done
WEB=$($KC get clients -r newgate -q clientId=newgate-web --fields id --format csv --noquotes)
$KC update "clients/$WEB" -r newgate -s directAccessGrantsEnabled=true
$KC delete "users/$($KC get users -r master -q username=tmp-admin -q exact=true --fields id --format csv --noquotes)" -r master
rm -f ~/.keycloak/kcadm.config
`;
  run(
    'docker',
    // Conteneur ponctuel de l'image Keycloak (README, étape 4) : son propre budget mémoire pour les
    // JVM de kc.sh et kcadm, et aucune étiquette Traefik (il ne reçoit pas de trafic).
    [
      'compose',
      'run',
      '--rm',
      '--no-deps',
      '-T',
      '-l',
      'traefik.enable=false',
      '-e',
      'USER_PW',
      '--entrypoint',
      'bash',
      'keycloak',
      '-s',
    ],
    // Mot de passe de test par l'environnement : jamais dans la ligne de commande (journaux).
    { cwd: ctx.stack, input: script, env: { USER_PW: ctx.userPassword } },
  );

  step('tenants (admin create-tenant)');
  for (const org of Object.values(ORGS)) {
    admin(ctx, ['create-tenant', '--org', org.alias, '--name', org.name, '--plan', 'business']);
  }
}

async function uploadFiles(ctx: Context): Promise<void> {
  step('40 fichiers par l’API');
  for (const owner of Object.keys(ORGS) as Owner[]) {
    const token = await getToken(owner, ctx.userPassword);
    const parentId = await rootId(token);
    for (const file of FILES.filter((f) => f.owner === owner)) {
      const { uploadId } = (await api(token, 'POST', '/drive/uploads', {
        parentId,
        name: file.name,
        sizeBytes: file.size,
      })) as { uploadId: string };
      await api(
        token,
        'PUT',
        `/drive/uploads/${uploadId}/content`,
        undefined,
        randomBytes(file.size),
      );
    }
  }
}

function verifyStorage(ctx: Context): ReturnType<typeof parseVerifyStorage> {
  return parseVerifyStorage(admin(ctx, ['verify-storage'], true));
}

function measureMemory(ctx: Context): void {
  step('mémoire au repos');
  const ids = compose(ctx, ['ps', '-q'], { capture: true }).stdout.split('\n').filter(Boolean);
  const stats = run(
    'docker',
    ['stats', '--no-stream', '--format', '{{.Name}}\t{{.MemUsage}}', ...ids],
    { capture: true },
  ).stdout;
  const services = stats
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name = '', usage = ''] = line.split('\t');
      return { name, bytes: parseMemUsage(usage) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const text = memorySummary(services);
  console.log(text);
  ctx.summary.push('### Mémoire au repos', '', '```', text, '```', '');
}

/** Cas d'écart : un contenu effacé directement dans SeaweedFS, avant la sauvegarde. */
function deleteOneBlob(): StorageIssue {
  step('cas d’écart : un contenu effacé dans SeaweedFS');
  const row = run(
    'docker',
    [
      'exec',
      'newgate-postgres',
      'psql',
      '-U',
      'postgres',
      '-d',
      'newgate',
      '-tAc',
      "SELECT tenant_id || ' ' || blob_id FROM drive.nodes WHERE blob_id IS NOT NULL AND size_bytes > 0 ORDER BY name LIMIT 1",
    ],
    { capture: true },
  ).stdout.trim();
  const [tenantId, blobId] = row.split(' ');
  if (tenantId === undefined || blobId === undefined)
    throw new RehearsalError(`aucun contenu : ${row}`);
  run('docker', ['exec', '-i', 'newgate-seaweedfs', 'weed', 'shell'], {
    input: `fs.rm /buckets/newgate/t/${tenantId}/drive/${blobId}\nexit\n`,
  });
  console.log(`effacé : ${tenantId}/${blobId}`);
  return { tenantId, blobId, problem: 'missing' };
}

/** 7. Sauvegarde comme le serveur : vidage Postgres, filer SeaweedFS, puis restic. */
function backup(ctx: Context): void {
  step('sauvegarde (pg_dumpall + restic)');
  const dump = join(ctx.backup, 'dump');
  mkdirSync(dump, { recursive: true });
  run('bash', [
    '-o',
    'pipefail',
    '-c',
    `docker exec newgate-postgres pg_dumpall --clean --if-exists -U postgres | gzip > '${dump}/newgate.sql.gz'`,
  ]);
  // Métadonnées du filer exportées à côté de ses fichiers : copie cohérente même si sa base change
  // pendant la copie de restic.
  run('docker', ['exec', '-i', 'newgate-seaweedfs', 'weed', 'shell'], {
    input: 'fs.meta.save -o /data/filer.meta /\nexit\n',
  });
  mkdirSync(join(ctx.backup, 'restic'), { recursive: true });
  restic(ctx, ['init']);
  restic(ctx, ['backup', '--exclude', join(ctx.data, 'postgres'), ctx.data, ctx.secrets, dump]);
}

function restic(ctx: Context, args: readonly string[], extraMounts: readonly string[] = []): void {
  const uid = process.getuid?.() ?? 1000;
  const gid = process.getgid?.() ?? 1000;
  const dump = join(ctx.backup, 'dump');
  run(
    'docker',
    [
      'run',
      '--rm',
      '--user',
      `${String(uid)}:${String(gid)}`,
      '-e',
      'RESTIC_PASSWORD',
      '-e',
      'RESTIC_REPOSITORY=/repo',
      '-e',
      'RESTIC_CACHE_DIR=/tmp/restic-cache',
      '-v',
      `${join(ctx.backup, 'restic')}:/repo`,
      '-v',
      `${ctx.data}:${ctx.data}:ro`,
      '-v',
      `${ctx.secrets}:${ctx.secrets}:ro`,
      '-v',
      `${dump}:${dump}:ro`,
      ...extraMounts,
      RESTIC_IMAGE,
      ...args,
    ],
    { env: { RESTIC_PASSWORD: ctx.resticPassword } },
  );
}

/** 8. Machine vierge : stack arrêtée, données, secrets et vidage effacés. */
function wipe(ctx: Context): void {
  step('machine vierge');
  compose(ctx, ['--profile', 'admin', 'down', '--remove-orphans']);
  for (const dir of [ctx.data, ctx.secrets, join(ctx.backup, 'dump')]) {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 9. restic restore, Postgres seul sur un dossier vide, rechargement du vidage, deploy.sh. */
function restore(ctx: Context): void {
  step('restauration (restic, psql, deploy.sh)');
  const target = join(ctx.backup, 'restored');
  mkdirSync(target, { recursive: true });
  // Montages vides pour que restic voie les mêmes chemins qu'à la sauvegarde ; restauration à côté.
  for (const dir of [ctx.data, ctx.secrets, join(ctx.backup, 'dump')])
    mkdirSync(dir, { recursive: true });
  restic(ctx, ['restore', 'latest', '--target', '/restored'], ['-v', `${target}:/restored`]);
  for (const dir of [ctx.data, ctx.secrets, join(ctx.backup, 'dump')]) {
    rmSync(dir, { recursive: true, force: true });
    renameSync(join(target, dir), dir);
  }
  makeDataDirs(ctx);
  compose(ctx, ['up', '-d', '--wait', 'postgres']);
  const reload = run(
    'bash',
    [
      '-o',
      'pipefail',
      '-c',
      `gunzip -c '${join(ctx.backup, 'dump', 'newgate.sql.gz')}' | docker exec -i newgate-postgres psql -U postgres -d postgres -q`,
    ],
    { capture: true },
  );
  // --clean recrée aussi le rôle postgres, qui existe déjà : seules ces erreurs sont attendues.
  const errors = reload.stderr
    .split('\n')
    .filter((line) => line.includes('ERROR'))
    .filter((line) => !/role "postgres" already exists|current user cannot be dropped/.test(line));
  if (errors.length > 0) throw new RehearsalError(`rechargement du vidage :\n${errors.join('\n')}`);
  run('sh', [join(ctx.stack, 'deploy.sh')], { cwd: ctx.stack });
}

async function rehearse(ctx: Context): Promise<void> {
  const digests = publishLocalImages(ctx);
  deployFresh(ctx, digests);
  createTenants(ctx);
  await uploadFiles(ctx);

  step('verify-storage');
  const before = verifyStorage(ctx);
  if (before.status !== 0 || before.checked !== FILES.length) {
    throw new RehearsalError(`verify-storage avant sauvegarde : ${JSON.stringify(before)}`);
  }
  ctx.summary.push(`- verify-storage: ${String(before.checked)}/${String(FILES.length)}`);

  measureMemory(ctx);
  const aliceBefore = await listing(await getToken('alice', ctx.userPassword));
  const deleted = deleteOneBlob();

  backup(ctx);
  wipe(ctx);
  restore(ctx);

  step('contrôles après restauration');
  const after = verifyStorage(ctx);
  const expected = [deleted];
  if (after.status !== 2 || JSON.stringify(after.issues) !== JSON.stringify(expected)) {
    throw new RehearsalError(
      `verify-storage après restauration : attendu code 2 et ${JSON.stringify(expected)}, obtenu ${JSON.stringify(after)}`,
    );
  }
  ctx.summary.push(
    `- écart attendu signalé : ${deleted.blobId} manquant (verify-storage code 2, ${String(after.checked)} vérifiés)`,
  );

  const health = await https(REHEARSAL_HOSTS.app, 'GET', '/health/ready');
  if (health.status !== 200) throw new RehearsalError(`/health/ready : ${String(health.status)}`);
  ctx.summary.push('- /health/ready : 200');

  const aliceAfter = await listing(await getToken('alice', ctx.userPassword));
  if (JSON.stringify(aliceAfter) !== JSON.stringify(aliceBefore)) {
    throw new RehearsalError(
      `fichiers d'Alice différents :\navant ${JSON.stringify(aliceBefore)}\naprès ${JSON.stringify(aliceAfter)}`,
    );
  }
  ctx.summary.push(`- fichiers d'Alice identiques (${String(aliceAfter.length)})`);
}

function teardown(ctx: Context): void {
  if (keep) {
    console.log(`\nNEWGATE_REHEARSAL_KEEP=1 : tout reste en place (${ctx.root}).`);
    return;
  }
  step('nettoyage');
  run('docker', ['compose', '--profile', 'admin', 'down', '--remove-orphans'], {
    cwd: ctx.stack,
    allowFail: true,
    capture: true,
  });
  run('docker', ['compose', '-f', TRAEFIK_COMPOSE, 'down'], { allowFail: true, capture: true });
  run('docker', ['rm', '-f', REGISTRY_CONTAINER], { allowFail: true, capture: true });
  rmSync(ctx.root, { recursive: true, force: true });
}

async function main(): Promise<number> {
  const root = mkdtempSync(join(tmpdir(), 'newgate-rehearsal-'));
  const ctx: Context = {
    root,
    stack: join(root, 'stacks', 'newgate'),
    data: join(root, 'data', 'newgate'),
    secrets: join(root, 'secrets'),
    backup: join(root, 'backup'),
    commit: run('git', ['rev-parse', 'HEAD'], { capture: true }).stdout.trim(),
    userPassword: `Rh-${randomBytes(18).toString('base64url')}`,
    resticPassword: randomBytes(24).toString('base64url'),
    summary: ['## Répétition de restauration', ''],
  };
  let status = 0;
  try {
    await rehearse(ctx);
    ctx.summary.push('', '**Restauration réussie.**');
  } catch (error) {
    status = 1;
    ctx.summary.push('', `**Échec :** ${error instanceof Error ? error.message : String(error)}`);
    if (!(error instanceof RehearsalError)) console.error(error);
  } finally {
    teardown(ctx);
  }
  const text = ctx.summary.join('\n');
  console.log(`\n${text}`);
  if (process.env.GITHUB_STEP_SUMMARY !== undefined) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  }
  return status;
}

process.exit(await main());
