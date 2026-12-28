// pnpm ops:rehearse : répétition de restauration (tâche 7). Sur une machine avec Docker, déploie la
// stack rendue comme sur le serveur (dossier temporaire au lieu de /srv, registre local, Traefik de
// répétition), crée 2 tenants, 40 fichiers, 40 événements, 40 contacts et un mot de passe d'application
// par l'API, efface un contenu directement dans SeaweedFS, sauvegarde comme le serveur (pg_dumpall +
// restic), crée un événement de plus, efface tout, restaure, redéploie, puis vérifie : verify-storage
// signale ce seul contenu manquant, l'API répond, fichiers, événements et contacts sont identiques
// (mêmes empreintes), l'événement d'après la sauvegarde est signalé manquant, et le mot de passe
// d'application ouvre encore le DAV ; enfin, un voisin sur le réseau partagé ne joint aucun service de
// NewGate, et aucun de ces services n'a de sortie Internet (D-71), sauf Stalwart pour le mail (D-73).
// Entre-temps, un voisin écrit à carol par l'entrée 25 de Traefik, qui lit le message en IMAP (D-82).
// Le vrai Collabora écrit aussi un document (D-84 à D-87) : contenu courant et versions doivent revenir à
// l'identique, et l'éditeur le rouvrir. Il ne joint que core et web. Enfin, la procédure d'incident est
// jouée, par les commandes du README de la stack. Résumé (mémoire comprise) sur la sortie standard et dans
// $GITHUB_STEP_SUMMARY.
//
// Visionneuse (D-94, D-95) : après la restauration, à travers Traefik, avec son journal d'accès, les aperçus
// sont essayés (rehearsal/viewer-steps.ts) : octets, refus, routes, en-têtes, /m/ et /a/, débit, journaux.
//
// Antivirus (D-88 à D-96) : `clamd` tourne avec les signatures de test du dépôt, écrites dans son volume ; la
// répétition ne télécharge jamais les signatures officielles (`freshclam` démarre sur un miroir qui ne se résout
// pas, puis est arrêté). Un EICAR et des fichiers sains reçoivent leur verdict, qui revient identique après la
// restauration (l'EICAR reste refusé) ; des contenus d'avant l'antivirus sont rattrapés par deploy.sh ; `clamd`
// arrêté pendant un dépôt laisse le contenu en attente, sans entrée dans la file des échecs ; une corbeille
// vidée entre le vidage de la base et la copie de S3 ne manque pas à la restauration (effacement différé,
// D-92) ; `clamd`, `freshclam` et leur réseau sont isolés ; un rechargement raté des signatures est réparé par
// la santé de l'hôte.
//
// NEWGATE_REHEARSAL_SKIP_BUILD=1 : images newgate-*:local déjà construites.
// NEWGATE_REHEARSAL_PART=backup|failures : un seul morceau (rehearsal/parts.ts) ; tout sinon.
// NEWGATE_REHEARSAL_KEEP=1 : ne rien arrêter ni effacer à la fin (diagnostic).
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import {
  CLAMAV_IMAGE,
  eicar,
  PUBLISHED_STALWART_IMAGE,
  writeTestSignatures,
} from '@newgate/testing';
import { Agent, buildConnector, fetch as undiciFetch } from 'undici';
import { connectEditor, type EditorClient } from '../compat/office/editor-client.ts';
import { browserLogin } from '../devstack/browser-login.ts';
import { localTag } from '../images/images.ts';
import {
  acmeStorage,
  arrangeMailbox,
  attachmentOf,
  type Certificate,
  type Conversation,
  type Credentials,
  delivery,
  ehlo,
  FORGED_IP,
  forgedHeader,
  idleSession,
  MAIL_DOMAIN,
  MAIL_PORTS,
  mailboxLines,
  messageWithAttachment,
  NEIGHBOUR_SCRIPT,
  readMailbox,
  SENDER_IP,
  sha256,
  verifyTls,
  wildcardCertificate,
} from './rehearsal/mail.ts';
import {
  editorTargets,
  incidentCommands,
  logLeaks,
  textMismatch,
  wopiHeaders,
} from './rehearsal/office.ts';
import {
  agedQueueSql,
  calmHealthMismatch,
  cutSignature,
  EXPECTED_SIGNATURE,
  freshclamOffline,
  INSTREAM_PROBE,
  isInfectedProblem,
  LEGACY_NAMES,
  legacySql,
  OUTAGE_NAME,
  parseInstreamReply,
  SCAN_SAMPLES,
  sampleBytes,
  scanLines,
  scanMemoryNote,
  TRASH_NAME,
  waitingScans,
} from './rehearsal/scan.ts';
import {
  compareListings,
  CONTACTS,
  EVENT_WINDOW,
  EVENTS,
  FILES,
  fingerprint,
  EDGE_NETWORK,
  memorySummary,
  neighbourProbe,
  parseNeighbourProbe,
  PROXY_NETWORK,
  type Owner,
  parseMemUsage,
  parseVerifyStorage,
  REGISTRY_PORT,
  REHEARSAL_HOSTS,
  REHEARSAL_IMAGES,
  rehearsalInstance,
  type StorageIssue,
  TRAEFIK_PORT,
  unexpectedModes,
} from './rehearsal/scenario.ts';
import { rehearsalPlan } from './rehearsal/parts.ts';
import { VIEWER_SAMPLES } from './rehearsal/viewer.ts';
import { checkViewer } from './rehearsal/viewer-steps.ts';
import { loadTemplates, renderStack, type VerifiedImage } from './stack/render.ts';
import { OFFICE_PROOF_KEY_FILE } from './stack/secrets.ts';
import { STALWART_PIN } from './stack/stalwart.ts';

const REPO = join(import.meta.dirname, '..', '..');
const TRAEFIK_COMPOSE = join(REPO, 'infra', 'stack', 'rehearsal', 'traefik.yml');
const REGISTRY_IMAGE =
  'registry:3.0.0@sha256:6c5666b861f3505b116bb9aa9b25175e71210414bd010d92035ff64018f9457e';
const RESTIC_IMAGE =
  'restic/restic:0.19.1@sha256:136600b6ff6843d61d355f7f71f460a166429f35de6fd11b568fece3c9a4d510';
const REGISTRY_CONTAINER = 'newgate-rehearsal-registry';
/**
 * Membre d'Alpha réservé à la connexion par navigateur : le realm lui fait enrôler un TOTP, après quoi
 * ses jetons par mot de passe demanderaient un code. Alice et Bob gardent les jetons par mot de passe.
 */
const DAV_USER = 'carol';
/** Adresse que carol a créée dans l'appli (D-105), absente d'`instance.yaml`. */
const CREATED_ADDRESS = `atelier@${MAIL_DOMAIN}`;
const ORGS: Record<Owner, { alias: string; name: string }> = {
  alice: { alias: 'alpha', name: 'Alpha' },
  bob: { alias: 'beta', name: 'Beta' },
};

/**
 * Le pare-feu et les unités systemd (mail-host.sh install) demandent root : seule la CI, machine
 * jetable, les installe. Ailleurs, la répétition dit qu'elle ne les a pas vérifiés.
 */
const withFirewall = process.env.CI !== undefined;
/** Sans root : dossiers au nom de celui qui lance, pare-feu contrôlé à part (checkFirewall). */
const DEPLOY_ENV = {
  NEWGATE_HOST_SKIP_ROOT: '1',
  NEWGATE_FIREWALL_SKIP: '1',
  // Pas de minuterie ici : la répétition lance wal-backup.sh elle-même.
  NEWGATE_WAL_SKIP: '1',
  // Signatures de test dans clamav-db (D-96) : scan-host.sh les accepte, jamais autrement.
  NEWGATE_SCAN_TEST_SIGNATURES: '1',
};
/** Volumes de l'antivirus (noms explicites de la stack) : hors sauvegarde, donc remis à neuf avec la machine. */
const SIGNATURES_VOLUME = 'newgate-clamav-db';
const CLAMD_TMP_VOLUME = 'newgate-clamd-tmp';

const keep = process.env.NEWGATE_REHEARSAL_KEEP === '1';
const plan = rehearsalPlan(process.env.NEWGATE_REHEARSAL_PART);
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
  rawHeaders: string[];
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
            rawHeaders: res.rawHeaders,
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
  kind: string;
  name: string;
  sizeBytes: number;
  scan: { status: string; signature: string | null } | null;
}

async function rootId(token: string): Promise<string> {
  return ((await api(token, 'GET', '/drive/root')) as Node).nodeId;
}

/** Contenu du dossier racine (toutes les pages). */
async function rootChildren(token: string): Promise<Node[]> {
  const root = await rootId(token);
  const items: Node[] = [];
  let cursor: string | null = null;
  do {
    const query: string = cursor === null ? '' : `?cursor=${encodeURIComponent(cursor)}`;
    const page = (await api(token, 'GET', `/drive/nodes/${root}/children${query}`)) as {
      items: Node[];
      next: string | null;
    };
    items.push(...page.items);
    cursor = page.next;
  } while (cursor !== null);
  return items;
}

/** Fichiers du dossier racine, triés : id, nom, taille. */
async function listing(token: string): Promise<string[]> {
  return (await rootChildren(token))
    .map((item) => `${item.nodeId}\t${item.name}\t${String(item.sizeBytes)}`)
    .sort();
}

/** Statut d'analyse de chaque fichier du dossier racine, trié : id, statut. */
async function scanStatuses(token: string): Promise<string[]> {
  return scanLines(await rootChildren(token));
}

/** `fetch` vers le Traefik de répétition, quel que soit l'hôte de l'URL (connexion par navigateur). */
// Boucle locale vers le Traefik de répétition, qui n'a qu'un certificat auto-signé.
// nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification
const connectTraefik = buildConnector({ rejectUnauthorized: false });
const traefikAgent = new Agent({
  connect: (opts, callback) => {
    connectTraefik(
      { ...opts, hostname: '127.0.0.1', port: String(TRAEFIK_PORT), servername: opts.hostname },
      callback,
    );
  },
});
/**
 * WebSocket de l'éditeur : en HTTP/1.1. Le connecteur annonce sinon HTTP/2, que Traefik accepte, et la
 * WebSocket demande alors un CONNECT étendu qu'il ne connaît pas.
 */
// nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification
const connectHttp1 = buildConnector({ rejectUnauthorized: false, allowH2: false });
const editorAgent = new Agent({
  allowH2: false,
  connect: (opts, callback) => {
    connectHttp1(
      { ...opts, hostname: '127.0.0.1', port: String(TRAEFIK_PORT), servername: opts.hostname },
      callback,
    );
  },
});
const traefikFetch = ((input: string | URL, init?: RequestInit) =>
  undiciFetch(input, {
    ...(init as Parameters<typeof undiciFetch>[1]),
    dispatcher: traefikAgent,
  })) as unknown as typeof fetch;

interface Occurrence {
  eventId: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
}

/** Événements de la période de la répétition, triés : id, titre, début, fin, journée entière. */
async function eventLines(token: string): Promise<string[]> {
  const query = new URLSearchParams(EVENT_WINDOW).toString();
  const page = (await api(token, 'GET', `/calendar/occurrences?${query}`)) as {
    items: Occurrence[];
    truncated: boolean;
  };
  if (page.truncated) throw new RehearsalError('liste des événements tronquée');
  return page.items
    .map((o) => [o.eventId, o.title, o.start, o.end, String(o.allDay)].join('\t'))
    .sort();
}

interface Contact {
  id: string;
  name: { full: string };
  emails: { value: string }[];
}

/** Contacts, triés : id, nom complet, adresses. */
async function contactLines(token: string): Promise<string[]> {
  const lines: string[] = [];
  let cursor: string | null = null;
  do {
    const query: string = cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
    const page = (await api(token, 'GET', `/contacts?limit=500${query}`)) as {
      items: Contact[];
      next: string | null;
    };
    for (const c of page.items)
      lines.push([c.id, c.name.full, c.emails.map((e) => e.value).join(',')].join('\t'));
    cursor = page.next;
  } while (cursor !== null);
  return lines.sort();
}

interface Snapshot {
  files: string[];
  scans: string[];
  events: string[];
  contacts: string[];
}

async function snapshot(token: string): Promise<Snapshot> {
  return {
    files: await listing(token),
    scans: await scanStatuses(token),
    events: await eventLines(token),
    contacts: await contactLines(token),
  };
}

interface AppPassword {
  username: string;
  secret: string;
}

/** PROPFIND sur le DAV, avec le mot de passe d'application : 207 attendu. */
async function davStatus(password: AppPassword): Promise<number> {
  const basic = Buffer.from(`${password.username}:${password.secret}`).toString('base64');
  const res = await https(REHEARSAL_HOSTS.dav, 'PROPFIND', '/dav/cal/', {
    headers: {
      authorization: `Basic ${basic}`,
      depth: '0',
      'content-type': 'application/xml; charset=utf-8',
    },
    body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/></d:prop></d:propfind>',
  });
  return res.status;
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
  /** Second facteur de carol, enrôlé à sa première connexion par navigateur. */
  secondFactor: { secret?: Buffer };
  certificate: Certificate;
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

/** Image poussée dans le registre local sous `rehearsal/<name>:<tag>` ; rend son empreinte. */
function pushLocal(source: string, name: string, tag: string): string {
  const repo = `localhost:${String(REGISTRY_PORT)}/rehearsal/${name}`;
  run('docker', ['tag', source, `${repo}:${tag}`]);
  run('docker', ['push', '-q', `${repo}:${tag}`], { capture: true });
  const repoDigests = run(
    'docker',
    ['image', 'inspect', '--format', '{{join .RepoDigests "\\n"}}', `${repo}:${tag}`],
    { capture: true },
  ).stdout;
  const digest = repoDigests
    .split('\n')
    .find((d) => d.startsWith(`${repo}@`))
    ?.slice(repo.length + 1);
  if (digest === undefined) throw new RehearsalError(`empreinte introuvable pour ${repo}`);
  return digest;
}

/**
 * 1. Images construites, poussées dans le registre local : empreintes comme celles de la CI.
 * newgate-stalwart n'est pas reconstruite (construction lente) : l'image publiée et épinglée est
 * copiée à côté des autres, sous l'étiquette que la stack attend.
 */
function publishLocalImages(ctx: Context): Record<VerifiedImage, string> {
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
  // Le port est publié avant que le registre écoute, et docker push ne réessaie pas.
  run('curl', [
    ...['-fsS', '--retry', '30', '--retry-delay', '1', '--retry-all-errors', '-o', '/dev/null'],
    `http://localhost:${String(REGISTRY_PORT)}/v2/`,
  ]);
  const digests = {} as Record<VerifiedImage, string>;
  for (const name of REHEARSAL_IMAGES) {
    digests[name] = pushLocal(localTag(name), `newgate-${name}`, `sha-${ctx.commit}`);
  }
  // Index multi-plateforme avec attestations : docker push n'en a localement qu'une partie, la copie
  // se fait donc de registre à registre. L'index est recréé : son empreinte est celle du registre local.
  const stalwart = `localhost:${String(REGISTRY_PORT)}/rehearsal/newgate-stalwart:sha-${STALWART_PIN.commit}`;
  run('docker', ['buildx', 'imagetools', 'create', '--tag', stalwart, PUBLISHED_STALWART_IMAGE], {
    capture: true,
  });
  const inspect = run('docker', ['buildx', 'imagetools', 'inspect', stalwart], {
    capture: true,
  }).stdout;
  const digest = /^Digest:\s+(sha256:[0-9a-f]{64})$/m.exec(inspect)?.[1];
  if (digest === undefined) throw new RehearsalError(`empreinte introuvable pour ${stalwart}`);
  digests.stalwart = digest;
  return digests;
}

/** 2. Stack rendue, dossiers de données, Traefik, secrets ; 3. deploy.sh. */
function deployFresh(ctx: Context, digests: Record<VerifiedImage, string>): void {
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
  // freshclam tourne tel que rendu (réseau, utilisateur, volume) mais sans miroir joignable : un démarrage de
  // freshclam télécharge aussitôt les signatures officielles, que la répétition ne prend jamais (D-96).
  files['freshclam.conf'] = freshclamOffline(files['freshclam.conf']);
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(ctx.stack, name), content);
    if (name.endsWith('.sh')) chmodSync(join(ctx.stack, name), 0o755);
  }
  makeDataDirs(ctx);
  // Lu par un conteneur sans droits (mail-host.sh le lui passe sur son entrée standard).
  writeFileSync(join(ctx.root, 'acme.json'), acmeStorage(ctx.certificate, 'rehearsal.test'), {
    mode: 0o600,
  });

  step('Traefik de répétition');
  run('docker', ['compose', '-f', TRAEFIK_COMPOSE, 'up', '-d', '--wait']);

  step('secrets.sh');
  makeSecrets(ctx);

  step('deploy.sh');
  deploy(ctx);
}

/** secrets.sh sans root : la clé de l'éditeur est donnée ensuite à son utilisateur, comme il le ferait. */
function makeSecrets(ctx: Context): void {
  run('sh', [join(ctx.stack, 'secrets.sh')], { env: { NEWGATE_SECRETS_SKIP_CHOWN: '1' } });
  asRoot(ctx, 'chown 1001:1001 "$0" && chmod 400 "$0"', [proofKeyFile(ctx)]);
}

const proofKeyFile = (ctx: Context): string => join(ctx.secrets, OFFICE_PROOF_KEY_FILE);

/** Commande de root sur les fichiers de la répétition, dans un conteneur jetable ; rend sa sortie. */
function asRoot(ctx: Context, script: string, args: readonly string[]): string {
  return run(
    'docker',
    [
      ...['run', '--rm', '--network', 'none', '-v', `${ctx.root}:${ctx.root}`],
      ...['--entrypoint', 'sh', RESTIC_IMAGE, '-c', script, ...args],
    ],
    { capture: true },
  ).stdout;
}

function deploy(ctx: Context): void {
  ensureSignatures(ctx);
  run('sh', [join(ctx.stack, 'deploy.sh')], { cwd: ctx.stack, env: DEPLOY_ENV });
}

const signaturesDir = (ctx: Context): string => join(ctx.root, 'clamav-test-signatures');

/**
 * Le volume `clamav-db` porte les signatures de test (D-96), comme une machine où freshclam aurait déjà téléchargé :
 * il n'est jamais sauvegardé (les signatures se retéléchargent), donc absent d'une machine restaurée. Remplit un
 * volume absent ; ne touche pas à un volume présent. Créé avec les étiquettes de Compose, qui le reconnaît ainsi.
 */
function ensureSignatures(ctx: Context): void {
  const exists = run('docker', ['volume', 'inspect', SIGNATURES_VOLUME], {
    capture: true,
    allowFail: true,
  });
  if (exists.status === 0) return;
  run(
    'docker',
    [
      ...['volume', 'create', '--label', `com.docker.compose.project=${basename(ctx.stack)}`],
      ...['--label', 'com.docker.compose.volume=clamav-db', SIGNATURES_VOLUME],
    ],
    { capture: true },
  );
  writeSignatures(ctx);
}

/** (Re)copie les signatures de test dans `clamav-db`, avec l'utilisateur et l'image de clamd. */
function writeSignatures(ctx: Context): void {
  writeTestSignatures(signaturesDir(ctx));
  run(
    'docker',
    [
      ...[
        'run',
        '--rm',
        '--network',
        'none',
        '--read-only',
        '--cap-drop',
        'ALL',
        '--user',
        '100:101',
      ],
      ...['-v', `${SIGNATURES_VOLUME}:/var/lib/clamav`, '-v', `${signaturesDir(ctx)}:/src:ro`],
      ...['--entrypoint', 'sh', CLAMAV_IMAGE, '-c'],
      'cp /src/newgate-eicar.hdb /src/newgate-test.ndb /var/lib/clamav/',
    ],
    { capture: true },
  );
}

/** Requête SQL en superutilisateur de la répétition (RLS ignorée), sur la base de NewGate ; rend sa sortie. */
const newgateSql = (query: string): string =>
  run(
    'docker',
    ['exec', '-i', 'newgate-postgres', 'psql', '-q', '-U', 'postgres', '-d', 'newgate'],
    {
      capture: true,
      input: `\\set ON_ERROR_STOP on\n\\pset tuples_only on\n\\pset format unaligned\n${query}\n`,
    },
  ).stdout.trim();

function makeDataDirs(ctx: Context): void {
  // wal/ : Postgres démarre avant deploy.sh à la restauration, et Docker le créerait au nom de root.
  for (const dir of ['postgres', 'seaweedfs', 'wal']) {
    mkdirSync(join(ctx.data, dir), { recursive: true });
    chmodSync(join(ctx.data, dir), 0o700);
  }
}

/** 4. Organisations et membres par la procédure du README (admin temporaire), puis tenants. */
function createTenants(ctx: Context): void {
  step('Keycloak : organisations et membres (README, étape 4)');
  const members = [
    ...(Object.entries(ORGS) as [Owner, { alias: string; name: string }][]).map(
      ([user, org]) => `${org.alias} ${user}`,
    ),
    `${ORGS.alice.alias} ${DAV_USER}`,
  ].join('\n');
  const script = `set -eu
KC=/opt/keycloak/bin/kcadm.sh
export TMP_ADMIN=tmp-admin TMP_PW="$(head -c 24 /dev/urandom | base64)"
/opt/keycloak/bin/kc.sh bootstrap-admin user --username:env TMP_ADMIN --password:env TMP_PW
$KC config credentials --server http://newgate-keycloak:8080 --realm master --user "$TMP_ADMIN" --password "$TMP_PW"
while read -r ALIAS LOGIN; do
  # Une organisation par alias, créée à sa première apparition. Ni le nom ni le domaine ne
  # contiennent l'alias : create-tenant le trouve quand même.
  ORG=$(eval "echo \\\${ORG_$ALIAS:-}")
  if [ -z "$ORG" ]; then
    ORG=$($KC create organizations -r newgate -i -s name="Organisation de $LOGIN" -s alias="$ALIAS" -s "domains=[{\\"name\\":\\"$LOGIN.rehearsal.test\\"}]")
    eval "ORG_$ALIAS=$ORG"
  fi
  $KC create users -r newgate -s username="$LOGIN" -s email="$LOGIN@$LOGIN.rehearsal.test" -s firstName="$LOGIN" -s lastName=Rehearsal -s enabled=true -s emailVerified=true
  $KC set-password -r newgate --username "$LOGIN" --new-password "$USER_PW"
  MEMBER=$($KC get users -r newgate -q username="$LOGIN" -q exact=true --fields id --format csv --noquotes)
  # Répétition seulement : pas d'action exigée à la création, jetons par mot de passe. Le realm
  # demande quand même un TOTP à la connexion par navigateur (carol, mot de passe d'application).
  $KC update "users/$MEMBER" -r newgate -s 'requiredActions=[]'
  $KC create "organizations/$ORG/members" -r newgate -b "\\"$MEMBER\\""
done <<'MEMBERS'
${members}
MEMBERS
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

/** Dépose un fichier dans la racine de l'utilisateur, par l'API (ouverture, puis contenu). */
async function putFile(
  token: string,
  parentId: string,
  name: string,
  bytes: Buffer,
): Promise<void> {
  const { uploadId } = (await api(token, 'POST', '/drive/uploads', {
    parentId,
    name,
    sizeBytes: bytes.length,
  })) as { uploadId: string };
  await api(token, 'PUT', `/drive/uploads/${uploadId}/content`, undefined, bytes);
}

async function uploadFiles(ctx: Context): Promise<void> {
  step('40 fichiers par l’API');
  for (const owner of Object.keys(ORGS) as Owner[]) {
    const token = await getToken(owner, ctx.userPassword);
    const parentId = await rootId(token);
    for (const file of FILES.filter((f) => f.owner === owner)) {
      await putFile(token, parentId, file.name, randomBytes(file.size));
    }
  }
}

/** Un EICAR, des fichiers sains et celui de la corbeille : leurs verdicts reviendront identiques (D-90). */
async function uploadScanSamples(ctx: Context): Promise<void> {
  step('antivirus : un EICAR et des fichiers sains');
  for (const owner of Object.keys(ORGS) as Owner[]) {
    const token = await getToken(owner, ctx.userPassword);
    const parentId = await rootId(token);
    for (const sample of SCAN_SAMPLES.filter((s) => s.owner === owner)) {
      await putFile(token, parentId, sample.name, sampleBytes(sample));
    }
    if (owner === 'alice') {
      await putFile(token, parentId, TRASH_NAME, sampleBytes({ name: TRASH_NAME, kind: 'clean' }));
    }
  }
}

/** Trois fichiers d'alice : après la restauration, le PDF s'aperçoit, le SVG se lit en texte, le dernier non. */
async function uploadViewerSamples(ctx: Context): Promise<void> {
  step('visionneuse : un PDF, un SVG et un fichier sans aperçu');
  const token = await getToken('alice', ctx.userPassword);
  const parentId = await rootId(token);
  for (const sample of Object.values(VIEWER_SAMPLES)) {
    await putFile(token, parentId, sample.name, sample.bytes);
  }
}

/** Utilisateurs dont les fichiers sont analysés. */
const OWNERS = Object.keys(ORGS) as Owner[];

/** Attend que plus aucun fichier de la racine n'attende son verdict. */
async function waitVerdicts(ctx: Context, what: string): Promise<void> {
  await until(
    `verdicts de l’antivirus (${what})`,
    async () => {
      for (const owner of OWNERS) {
        const items = await rootChildren(await getToken(owner, ctx.userPassword));
        if (waitingScans(items) > 0) return undefined;
      }
      return true;
    },
    300_000,
  );
}

/** Tout fichier est `clean`, sauf l'EICAR, `infected` sous le nom de la signature de test. */
async function checkVerdicts(ctx: Context): Promise<void> {
  step('antivirus : verdicts');
  const wrong: string[] = [];
  let files = 0;
  for (const owner of OWNERS) {
    for (const item of await rootChildren(await getToken(owner, ctx.userPassword))) {
      if (item.kind !== 'file') continue;
      files += 1;
      const infected = SCAN_SAMPLES.some((s) => s.kind === 'eicar' && s.name === item.name);
      const status = item.scan?.status ?? 'absent';
      if (status !== (infected ? 'infected' : 'clean')) wrong.push(`${item.name} : ${status}`);
      if (infected && !EXPECTED_SIGNATURE.test(item.scan?.signature ?? '')) {
        wrong.push(`${item.name} : signature ${item.scan?.signature ?? 'absente'}`);
      }
    }
  }
  if (wrong.length > 0) throw new RehearsalError(`verdicts inattendus :\n${wrong.join('\n')}`);
  await checkInfectedRefused(ctx);
  ctx.summary.push(
    `- antivirus : ${String(files)} fichiers analysés, tous clean sauf l’EICAR (infected, signature de test), refusé au téléchargement (409 file-infected)`,
  );
}

/** Demande de téléchargement de `nodeId` : statut et corps de la réponse. */
async function downloadAnswer(token: string, nodeId: string): Promise<Response> {
  return https(REHEARSAL_HOSTS.app, 'POST', `/api/v1/drive/nodes/${nodeId}/download`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
  });
}

async function nodeNamed(token: string, name: string): Promise<Node> {
  const found = (await rootChildren(token)).find((item) => item.name === name);
  if (found === undefined) throw new RehearsalError(`fichier « ${name} » introuvable`);
  return found;
}

/** L'EICAR d'alice : pas de ticket, 409 `/problems/file-infected`. */
async function checkInfectedRefused(ctx: Context): Promise<void> {
  const token = await getToken('alice', ctx.userPassword);
  const eicarName = SCAN_SAMPLES.find((s) => s.kind === 'eicar')?.name ?? '';
  const answer = await downloadAnswer(token, (await nodeNamed(token, eicarName)).nodeId);
  if (!isInfectedProblem(answer.status, answer.body.toString())) {
    throw new RehearsalError(
      `téléchargement de l’EICAR : ${String(answer.status)} au lieu de 409 file-infected`,
    );
  }
}

/** Un fichier sain se télécharge, octet pour octet. */
async function checkCleanDownload(ctx: Context, name: string): Promise<void> {
  const token = await getToken('alice', ctx.userPassword);
  const node = await nodeNamed(token, name);
  const link = (await api(token, 'POST', `/drive/nodes/${node.nodeId}/download`)) as {
    url: string;
  };
  const content = await https(REHEARSAL_HOSTS.app, 'GET', link.url);
  if (content.status !== 200 || !content.body.equals(sampleBytes({ name, kind: 'clean' }))) {
    throw new RehearsalError(`téléchargement de « ${name} » : ${String(content.status)}`);
  }
}

/** Connexion par navigateur de carol, à travers Traefik ; son TOTP est enrôlé la première fois. */
const signInCarol = (ctx: Context): Promise<string> =>
  browserLogin(
    { username: DAV_USER, password: ctx.userPassword },
    {
      issuer: `https://${REHEARSAL_HOSTS.auth}/realms/newgate`,
      redirectUri: `https://${REHEARSAL_HOSTS.app}/auth/callback`,
      fetch: traefikFetch,
      secondFactor: ctx.secondFactor,
    },
  );

/** 20 événements et 20 contacts par utilisateur ; deux mots de passe d'application pour carol. */
async function createGroupware(ctx: Context): Promise<{ dav: AppPassword; token: string }> {
  step('40 événements et 40 contacts par l’API');
  for (const owner of Object.keys(ORGS) as Owner[]) {
    const token = await getToken(owner, ctx.userPassword);
    for (const event of EVENTS.filter((e) => e.owner === owner)) {
      await api(token, 'POST', '/calendar/events', {
        title: event.title,
        start: event.start,
        end: event.end,
        allDay: event.allDay,
        timeZone: EVENT_WINDOW.timeZone,
      });
    }
    for (const contact of CONTACTS.filter((c) => c.owner === owner)) {
      await api(token, 'POST', '/contacts', {
        name: { given: contact.given, family: contact.family, full: contact.full },
        emails: [{ type: 'work', value: contact.email }],
      });
    }
  }

  step('mot de passe d’application (connexion par navigateur, D-62)');
  // Le jeton par mot de passe n'a pas d'auth_time : la création exige une connexion récente.
  const token = await signInCarol(ctx);
  const settings = (await api(token, 'GET', '/app-passwords/dav-settings')) as {
    username: string;
  };
  const created = (await api(token, 'POST', '/app-passwords', { label: 'répétition' })) as {
    secret: string;
  };
  const password = { username: settings.username, secret: created.secret };
  const status = await davStatus(password);
  if (status !== 207) throw new RehearsalError(`DAV avant sauvegarde : ${String(status)}`);
  return { dav: password, token };
}

/** Thunderbird trouve ses réglages par Traefik (D-74) ; le reste de Stalwart n'est pas sur cet hôte. */
async function checkAutoconfig(): Promise<void> {
  const host = `autoconfig.${MAIL_DOMAIN}`;
  const config = await https(
    host,
    'GET',
    `/mail/config-v1.1.xml?emailaddress=${encodeURIComponent(`carol@${MAIL_DOMAIN}`)}`,
  );
  const xml = config.body.toString('utf8');
  const servers = [...xml.matchAll(/<hostname>([^<]+)<\/hostname>\s*<port>(\d+)<\/port>/g)].map(
    (m) => `${m[1] ?? ''}:${m[2] ?? ''}`,
  );
  const expected = [`${REHEARSAL_HOSTS.dav}:993`, `${REHEARSAL_HOSTS.dav}:465`];
  if (config.status !== 200 || servers.join() !== expected.join()) {
    throw new RehearsalError(`configuration de Thunderbird (${String(config.status)}) :\n${xml}`);
  }
  const closed = await https(host, 'GET', '/jmap/session');
  if (closed.status !== 404) {
    throw new RehearsalError(`${host}/jmap/session : ${String(closed.status)} au lieu de 404`);
  }
}

/** L'adresse créée dans l'appli ouvre la boîte en IMAP : Stalwart l'a, sans que `core` l'ait reposée. */
async function checkCreatedAddress(carol: Credentials): Promise<void> {
  try {
    await readMailbox({ ...carol, username: CREATED_ADDRESS });
  } catch (error) {
    throw new RehearsalError(
      `adresse créée dans l’appli perdue au déploiement : ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Le compte de carol existe : un second déploiement lui donne son adresse lisible (README), et les
 * enregistrements DNS ont alors leurs clés DKIM. Puis un mot de passe d'application « Mail ».
 */
async function openMail(ctx: Context, token: string): Promise<Credentials> {
  step('adresse de carol (second deploy.sh), mot de passe d’application « Mail »');
  const { username } = (await api(token, 'GET', '/app-passwords/dav-settings')) as {
    username: string;
  };
  // Une adresse créée dans l'appli (D-105), en base seulement : deploy.sh doit la poser lui aussi.
  newgateSql(`insert into mail.addresses (tenant_id, id, user_id, address, state)
    select tenant_id, gen_random_uuid(), user_id, '${CREATED_ADDRESS}', 'active'
    from mail.accounts where account_name = '${username}'`);
  deploy(ctx);
  const records = readFileSync(join(ctx.stack, 'dns-records.txt'), 'utf8');
  for (const expected of [
    `${MAIL_DOMAIN}. IN MX 10 ${REHEARSAL_HOSTS.mail}.`,
    `_imaps._tcp.${MAIL_DOMAIN}. IN SRV 0 1 993 ${REHEARSAL_HOSTS.dav}.`,
    `._domainkey.${MAIL_DOMAIN}. IN TXT`,
    `autoconfig.${MAIL_DOMAIN}. IN CNAME ${REHEARSAL_HOSTS.dav}.`,
  ]) {
    if (!records.includes(expected)) {
      throw new RehearsalError(`dns-records.txt sans « ${expected} » :\n${records}`);
    }
  }
  await checkAutoconfig();
  const created = (await api(token, 'POST', '/app-passwords', {
    label: 'répétition, mail',
    profile: 'mail',
  })) as { secret: string };
  const carol = { username: `carol@${MAIL_DOMAIN}`, secret: created.secret };
  await checkCreatedAddress(carol);
  return carol;
}

/** Conversation SMTP depuis un conteneur d'une autre stack, à une adresse connue. */
function neighbourSmtp(network: string, conversation: Conversation, ip?: string): string[] {
  const image = run('docker', ['inspect', '--format', '{{.Config.Image}}', 'newgate-core'], {
    capture: true,
  }).stdout.trim();
  const output = run(
    'docker',
    [
      ...['run', '-i', '--rm', '--network', network, ...(ip === undefined ? [] : ['--ip', ip])],
      ...['--entrypoint', 'node', image, '-e', NEIGHBOUR_SCRIPT],
    ],
    { capture: true, input: JSON.stringify(conversation) },
  ).stdout;
  return JSON.parse(output) as string[];
}

interface Received {
  subject: string;
  attachment: string;
}

/** Courrier venu d'un voisin par l'entrée publique (D-82), et ce que cette entrée doit refuser. */
async function exchangeMail(ctx: Context, carol: Credentials): Promise<Received> {
  step('mail : réception par Traefik, adresse réelle, refus');
  const TRAEFIK = { host: 'newgate-rehearsal-traefik', port: 25 };
  const attachment = randomBytes(300_000);
  const subject = `repetition ${randomBytes(6).toString('hex')}`;
  const to = carol.username;
  const accepted = neighbourSmtp(
    EDGE_NETWORK,
    { ...TRAEFIK, lines: delivery(to, messageWithAttachment(to, subject, attachment)) },
    SENDER_IP,
  );
  if (!accepted.some((reply) => /^250 .*queued/i.test(reply))) {
    throw new RehearsalError(`message refusé :\n${accepted.join('\n')}`);
  }
  const message = await waitForMessage(carol, subject);
  const received = message.replace(/\r\n[ \t]+/g, ' ');
  if (!new RegExp(`^Received: from .*${SENDER_IP.replaceAll('.', '\\.')}`, 'm').test(received)) {
    throw new RehearsalError(`adresse réelle absente de Received :\n${received.slice(0, 2000)}`);
  }
  if (sha256(attachmentOf(message)) !== sha256(attachment)) {
    throw new RehearsalError('pièce jointe différente de celle envoyée');
  }
  ctx.summary.push(
    '- message d’un voisin reçu par Traefik et lu en IMAP : adresse réelle dans Received, pièce jointe identique',
  );

  // En-tête PROXY forgé : par Traefik (qui met le sien devant), puis en direct sur le réseau proxy.
  for (const [network, host] of [
    [EDGE_NETWORK, TRAEFIK.host],
    [PROXY_NETWORK, 'newgate-stalwart'],
  ] as const) {
    const replies = neighbourSmtp(network, {
      host,
      port: 25,
      preamble: forgedHeader(),
      lines: delivery(to, messageWithAttachment(to, 'usurpation', attachment.subarray(0, 100))),
    });
    if (replies.some((reply) => /^250 .*queued/i.test(reply))) {
      throw new RehearsalError(`message accepté après un en-tête PROXY forgé (${host})`);
    }
  }
  ctx.summary.push(`- en-tête PROXY forgé (${FORGED_IP}) : jamais cru, session sans suite`);

  const open = neighbourSmtp(EDGE_NETWORK, {
    ...TRAEFIK,
    lines: delivery('victime@example.com', 'Subject: relais\r\n\r\nnon').slice(0, 3),
  });
  if (!/^550 /.test(open.at(-1) ?? '')) {
    throw new RehearsalError(`relais ouvert ? réponse à RCPT : ${open.at(-1) ?? 'aucune'}`);
  }
  const entry = await ehlo(MAIL_PORTS.smtp);
  if (!entry.banner.startsWith(`220 ${REHEARSAL_HOSTS.mail} `) || /AUTH/.test(entry.extensions)) {
    throw new RehearsalError(`entrée 25 : ${entry.banner}\n${entry.extensions}`);
  }
  ctx.summary.push('- entrée 25 : nom public annoncé, pas d’authentification, relais refusé (550)');

  for (const port of [MAIL_PORTS.imaps, MAIL_PORTS.submissions]) {
    const verified = await verifyTls(port, REHEARSAL_HOSTS.dav, ctx.certificate.cert);
    if (verified !== 'ok') throw new RehearsalError(`TLS du port ${String(port)} : ${verified}`);
  }
  if (!/STARTTLS/.test((await ehlo(MAIL_PORTS.submission)).extensions)) {
    throw new RehearsalError('587 sans STARTTLS');
  }
  ctx.summary.push('- 993 et 465 : certificat exporté de Traefik, vérifié ; 587 : STARTTLS');
  return { subject, attachment: sha256(attachment) };
}

async function waitForMessage(account: Credentials, subject: string): Promise<string> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const found = (await readMailbox(account)).find((m) => m.raw.includes(`Subject: ${subject}`));
    if (found !== undefined) return found.raw;
    if (Date.now() > deadline) throw new RehearsalError(`message « ${subject} » jamais reçu`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

// ---------------------------------------------------------------- éditeur Office (D-84 à D-87)

const WOPI_URL = 'http://newgate-core:3000';

/** Réponse de POST /drive/nodes/:id/edit. */
interface EditSession {
  action: string;
  accessToken: string;
  accessTokenTtl: number;
  lockedUntil?: string;
}

interface RehearsedDocument {
  nodeId: string;
  text: string;
  /** Contenu courant, puis versions : identifiant, taille, SHA-256. */
  contents: string[];
}

const tokenOfAlice = (ctx: Context): Promise<string> => getToken('alice', ctx.userPassword);

/** Jetons d'édition remis pendant la répétition : aucun journal ne doit les contenir. */
const editTokens: string[] = [];

async function editSession(ctx: Context, nodeId: string): Promise<EditSession> {
  const session = (await api(
    await tokenOfAlice(ctx),
    'POST',
    `/drive/nodes/${nodeId}/edit`,
  )) as EditSession;
  editTokens.push(session.accessToken);
  return session;
}

/** Journaux des conteneurs par lesquels passent les jetons d'édition (D-85). */
const EDITOR_PATH = [
  'newgate-rehearsal-traefik',
  'newgate-web',
  'newgate-collabora',
  'newgate-core',
] as const;

/** Aucun jeton d'édition ni `access_token=` dans ces journaux ; rend le nombre de lignes lues. */
function checkEditorLogs(when: string): number {
  let lines = 0;
  for (const container of EDITOR_PATH) {
    const { stdout, stderr } = run('docker', ['logs', container], { capture: true });
    const logs = `${stdout}\n${stderr}`;
    lines += logs.split('\n').length;
    const leaks = logLeaks(logs, editTokens);
    if (leaks.length > 0) {
      throw new RehearsalError(
        `journal de ${container} (${when}) : ${leaks.join(', ')} sur ${String(editTokens.length)} jetons`,
      );
    }
  }
  return lines;
}

async function until<T>(
  what: string,
  read: () => Promise<T | undefined>,
  timeoutMs = 60_000,
): Promise<T> {
  for (const deadline = Date.now() + timeoutMs; ; await new Promise((r) => setTimeout(r, 1000))) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new RehearsalError(`${what} : toujours pas après le délai`);
  }
}

/** Session d'un fichier que plus aucune autre ne verrouille : sinon la même version continuerait (D-87). */
const freeSession = (ctx: Context, nodeId: string): Promise<EditSession> =>
  until('verrou d’édition rendu', async () => {
    const session = await editSession(ctx, nodeId);
    return session.lockedUntil === undefined ? session : undefined;
  });

/** Ouvre le document comme le navigateur : la page, puis sa WebSocket, à travers Traefik et web. */
async function openEditor(session: EditSession, nodeId: string): Promise<EditorClient> {
  const { action, accessToken, accessTokenTtl } = session;
  const url = new URL(action);
  const page = await https(url.host, 'POST', `${url.pathname}${url.search}`, {
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      access_token: accessToken,
      access_token_ttl: String(accessTokenTtl),
    }).toString(),
  });
  if (url.host !== REHEARSAL_HOSTS.office || page.status !== 200) {
    throw new RehearsalError(`page de l'éditeur (${url.host}) : ${String(page.status)}`);
  }
  const client = await connectEditor({
    url: url.origin,
    wopiSrc: `${WOPI_URL}/wopi/files/${nodeId}`,
    token: accessToken,
    tokenTtl: accessTokenTtl,
    dispatcher: editorAgent,
  });
  await client.loaded();
  return client;
}

/** Contenu courant d'abord, puis versions de la plus récente à la plus ancienne. */
async function documentContents(ctx: Context, nodeId: string): Promise<string[]> {
  const token = await tokenOfAlice(ctx);
  const { items } = (await api(token, 'GET', `/drive/nodes/${nodeId}/versions`)) as {
    items: { versionId: string | null; sizeBytes: number }[];
  };
  const lines: string[] = [];
  for (const { versionId, sizeBytes } of items) {
    const path = versionId === null ? '' : `/versions/${versionId}`;
    const link = (await api(token, 'POST', `/drive/nodes/${nodeId}${path}/download`)) as {
      url: string;
    };
    const content = await https(REHEARSAL_HOSTS.app, 'GET', link.url);
    if (content.status !== 200) {
      throw new RehearsalError(`contenu du document : ${String(content.status)}`);
    }
    lines.push([versionId ?? 'courant', String(sizeBytes), sha256(content.body)].join('\t'));
  }
  return lines;
}

/** Date du contenu courant, lue dans la liste des versions. */
async function currentAt(ctx: Context, nodeId: string): Promise<string> {
  const token = await tokenOfAlice(ctx);
  const { items } = (await api(token, 'GET', `/drive/nodes/${nodeId}/versions`)) as {
    items: { at: string }[];
  };
  return items[0]?.at ?? '';
}

/** Tape `text`, enregistre, et attend que le contenu courant ait changé (sa date, sans téléchargement). */
async function typeAndSave(
  ctx: Context,
  nodeId: string,
  client: EditorClient,
  text: string,
): Promise<void> {
  const before = await currentAt(ctx, nodeId);
  await client.type(text);
  client.save();
  await until('enregistrement par l’éditeur', async () =>
    (await currentAt(ctx, nodeId)) === before ? undefined : true,
  );
}

async function expectText(client: EditorClient, expected: string): Promise<void> {
  const mismatch = textMismatch(await client.text(), expected);
  if (mismatch !== undefined) throw new RehearsalError(mismatch);
}

/**
 * Un document écrit par le vrai Collabora. Deux enregistrements dans une première session, qui ne font
 * qu'une version (D-87), puis un dans une seconde : trois contenus à retrouver.
 */
async function writeDocument(ctx: Context): Promise<RehearsedDocument> {
  step('éditeur Office : un document écrit en deux sessions');
  const health = await https(REHEARSAL_HOSTS.office, 'GET', '/health');
  const closed = await https(REHEARSAL_HOSTS.office, 'GET', '/hosting/discovery');
  if (health.status !== 200 || closed.status !== 404) {
    throw new RehearsalError(
      `éditeur : /health ${String(health.status)}, /hosting/discovery ${String(closed.status)}`,
    );
  }
  const { nodeId } = await createDocument(ctx, 'Compte rendu de la répétition');
  const first = await openEditor(await editSession(ctx, nodeId), nodeId);
  await typeAndSave(ctx, nodeId, first, 'un ');
  await typeAndSave(ctx, nodeId, first, 'deux ');
  first.close();

  const second = await openEditor(await freeSession(ctx, nodeId), nodeId);
  await expectText(second, 'un deux');
  await typeAndSave(ctx, nodeId, second, 'trois');
  const editing = `éditeur avec un document ouvert : ${memoryOf('newgate-collabora')}`;
  console.log(editing);
  ctx.summary.push(`- ${editing}`);
  second.close();
  await freeSession(ctx, nodeId);

  const contents = await documentContents(ctx, nodeId);
  const hashes = new Set(contents.map((line) => line.split('\t')[2]));
  if (contents.length !== 3 || hashes.size !== 3) {
    throw new RehearsalError(`trois contenus distincts attendus :\n${contents.join('\n')}`);
  }
  return { nodeId, text: 'un deux trois', contents };
}

/**
 * `core` relaie l'éditeur (D-128) : son arrêt ferme les documents. Collabora doit garder le texte pas encore
 * enregistré jusqu'à son retour (`limit_store_failures` ; il l'abandonnait au bout de 10 s par défaut).
 */
async function rehearseCoreRestart(ctx: Context): Promise<void> {
  step('core arrêté 40 s pendant la frappe (D-128)');
  const { nodeId } = await createDocument(ctx, 'Pendant une mise à jour');
  const client = await openEditor(await editSession(ctx, nodeId), nodeId);
  await typeAndSave(ctx, nodeId, client, 'enregistré ');
  const before = await currentAt(ctx, nodeId);
  await client.type('pas encore');
  compose(ctx, ['stop', 'core']);
  await sleep(40_000);
  compose(ctx, ['up', '-d', '--no-deps', '--wait', 'core']);
  await until('enregistrement du texte tapé avant l’arrêt de core', async () =>
    (await currentAt(ctx, nodeId)) === before ? undefined : true,
  );
  client.close();
  const reopened = await openEditor(await freeSession(ctx, nodeId), nodeId);
  await expectText(reopened, 'enregistré pas encore');
  reopened.close();
  await freeSession(ctx, nodeId);
  ctx.summary.push('- core arrêté 40 s : le texte tapé juste avant est enregistré à son retour');
}

async function createDocument(ctx: Context, name: string): Promise<Node> {
  const token = await tokenOfAlice(ctx);
  return (await api(token, 'POST', `/drive/nodes/${await rootId(token)}/documents`, {
    kind: 'document',
    name,
  })) as Node;
}

/** Après une restauration : contenu courant et versions à l'identique, et l'éditeur rouvre le document. */
async function checkDocument(ctx: Context, document: RehearsedDocument): Promise<void> {
  step('document et versions après restauration');
  const now = await documentContents(ctx, document.nodeId);
  if (now.join('\n') !== document.contents.join('\n')) {
    throw new RehearsalError(
      `document différent : ${JSON.stringify(compareListings(document.contents, now))}`,
    );
  }
  const client = await openEditor(await freeSession(ctx, document.nodeId), document.nodeId);
  await expectText(client, document.text);
  client.close();
  ctx.summary.push(
    '- document et ses 2 versions identiques (SHA-256), rouvert par l’éditeur avec son texte',
  );
}

const memoryOf = (container: string): string =>
  run('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}', container], {
    capture: true,
  }).stdout.trim();

const imageOf = (container: string): string =>
  run('docker', ['inspect', '--format', '{{.Config.Image}}', container], {
    capture: true,
  }).stdout.trim();

const WOPI_CALL = `
let input = '';
process.stdin.on('data', (chunk) => { input += chunk; }).on('end', async () => {
  const { url, headers } = JSON.parse(input);
  console.log((await fetch(url, { headers })).status);
});
`;

/** Lecture des informations du fichier, signée avec `key`, depuis la place de l'éditeur sur le réseau. */
function wopiStatus(key: string, nodeId: string, token: string): number {
  const url = `${WOPI_URL}/wopi/files/${nodeId}?access_token=${token}`;
  return Number(
    run(
      'docker',
      [
        ...['run', '-i', '--rm', '--network', 'container:newgate-collabora'],
        ...['--entrypoint', 'node', imageOf('newgate-core'), '-e', WOPI_CALL],
      ],
      { capture: true, input: JSON.stringify({ url, headers: wopiHeaders(key, token, url) }) },
    ).stdout,
  );
}

const readProofKey = (ctx: Context): string => asRoot(ctx, 'cat "$0"', [proofKeyFile(ctx)]);

/**
 * Éditeur soupçonné d'être compromis : la procédure du README, commande par commande, document ouvert.
 * L'ancien jeton et l'ancienne clé ne valent plus rien, les autres secrets n'ont pas changé, et l'on
 * travaille de nouveau.
 */
async function rehearseIncident(ctx: Context, document: RehearsedDocument): Promise<void> {
  step('incident sur l’éditeur : procédure du README');
  const { nodeId } = document;
  const stolen = await freeSession(ctx, nodeId);
  const client = await openEditor(stolen, nodeId);
  const oldKey = readProofKey(ctx);
  const expectStatus = (what: string, key: string, token: string, expected: number) => {
    const status = wopiStatus(key, nodeId, token);
    if (status !== expected) {
      throw new RehearsalError(`${what} : ${String(status)} au lieu de ${String(expected)}`);
    }
  };
  expectStatus('jeton et clé avant la procédure', oldKey, stolen.accessToken, 200);

  // Avant la procédure aussi : core et l'éditeur, recréés, perdent leurs journaux.
  const before = checkEditorLogs('avant la procédure');
  const otherSecrets = secretsFingerprint(ctx);
  for (const command of incidentCommands(readFileSync(join(ctx.stack, 'README.md'), 'utf8'))) {
    console.log(`$ ${command}`);
    // Sans root ici ; secrets.sh a besoin qu'on donne ensuite la clé à l'utilisateur de l'éditeur.
    if (command === 'sudo ./secrets.sh') makeSecrets(ctx);
    else run('sh', ['-c', command.replace(/^sudo /, '')], { cwd: ctx.stack });
  }
  client.close();
  if (secretsFingerprint(ctx) !== otherSecrets) {
    throw new RehearsalError('la procédure a changé d’autres secrets que la clé de l’éditeur');
  }

  const newKey = readProofKey(ctx);
  const fresh = await freeSession(ctx, nodeId);
  expectStatus('nouveau jeton, nouvelle clé', newKey, fresh.accessToken, 200);
  expectStatus('nouveau jeton, ancienne clé', oldKey, fresh.accessToken, 500);
  expectStatus('ancien jeton, nouvelle clé', newKey, stolen.accessToken, 404);
  const reopened = await openEditor(fresh, nodeId);
  await expectText(reopened, document.text);
  reopened.close();

  const created = await createDocument(ctx, 'Après l’incident');
  const next = await openEditor(await editSession(ctx, created.nodeId), created.nodeId);
  await typeAndSave(ctx, created.nodeId, next, 'reprise');
  next.close();
  const after = checkEditorLogs('après la procédure');
  ctx.summary.push(
    '- incident sur l’éditeur (commandes du README, document ouvert) : ancien jeton et ancienne clé refusés, autres secrets inchangés, documents rouverts et enregistrés ensuite',
    `- aucun des ${String(editTokens.length)} jetons d’édition, ni \`access_token=\`, dans les journaux de ${EDITOR_PATH.join(', ')} (${String(before)} lignes avant la procédure, ${String(after)} après)`,
  );
}

/** Empreinte de tous les fichiers de secrets, sauf la clé de l'éditeur. */
const secretsFingerprint = (ctx: Context): string =>
  asRoot(
    ctx,
    `find "$0" -type f ! -name ${OFFICE_PROOF_KEY_FILE} -exec sha256sum {} + | sort | sha256sum`,
    [ctx.secrets],
  );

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
  const note = scanMemoryNote(services);
  console.log(note);
  ctx.summary.push(`- ${note}`, '');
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
      "SELECT tenant_id || ' ' || blob_id FROM drive.nodes WHERE blob_id IS NOT NULL AND size_bytes > 0 AND name NOT LIKE '%.docx' AND name NOT LIKE 'analyse-%' ORDER BY name LIMIT 1",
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

/** 7. Sauvegarde comme le serveur, première moitié : le vidage de Postgres. */
function backupDatabase(ctx: Context): void {
  step('sauvegarde : pg_dumpall');
  const dump = join(ctx.backup, 'dump');
  mkdirSync(dump, { recursive: true });
  // Non compressé (D-80) : restic compresse, et ne recopie que ce qui a changé depuis la veille.
  run('bash', [
    '-c',
    `docker exec newgate-postgres pg_dumpall --clean --if-exists -U postgres > '${dump}/newgate.sql'`,
  ]);
}

/** Seconde moitié : filer SeaweedFS, puis restic. Après le vidage, comme la nuit (D-92). */
function backupFiles(ctx: Context): void {
  step('sauvegarde : filer SeaweedFS + restic');
  const dump = join(ctx.backup, 'dump');
  // Métadonnées du filer exportées à côté de ses fichiers : copie cohérente même si sa base change
  // pendant la copie de restic.
  run('docker', ['exec', '-i', 'newgate-seaweedfs', 'weed', 'shell'], {
    input: 'fs.meta.save -o /data/filer.meta /\nexit\n',
  });
  mkdirSync(join(ctx.backup, 'restic'), { recursive: true });
  restic(ctx, ['init']);
  restic(ctx, [
    ...['backup', '--tag', 'newgate'],
    ...['--exclude', join(ctx.data, 'postgres'), '--exclude', join(ctx.data, 'wal')],
    ...[ctx.data, ctx.secrets, dump],
  ]);
}

/**
 * En root, comme sur le serveur : la clé de l'éditeur n'est lisible que par son utilisateur, et la
 * restauration rend les propriétaires. Le dépôt revient ensuite à celui qui lance la répétition.
 */
function restic(ctx: Context, args: readonly string[], mounts?: readonly string[]): void {
  const owner = `${String(process.getuid?.() ?? 1000)}:${String(process.getgid?.() ?? 1000)}`;
  const dump = join(ctx.backup, 'dump');
  // Par défaut, ce que la sauvegarde lit, en lecture seule.
  const volumes = mounts ?? [ctx.data, ctx.secrets, dump].map((dir) => `${dir}:${dir}:ro`);
  run(
    'docker',
    [
      ...['run', '--rm', '-e', 'RESTIC_PASSWORD', '-e', 'RESTIC_REPOSITORY=/repo'],
      ...['-e', 'RESTIC_CACHE_DIR=/tmp/restic-cache', '-e', `OWNER=${owner}`],
      ...['-v', `${join(ctx.backup, 'restic')}:/repo`],
      ...volumes.flatMap((volume) => ['-v', volume]),
      ...['--entrypoint', 'sh', RESTIC_IMAGE, '-c'],
      'restic "$@"; code=$?; chown -R "$OWNER" /repo; exit $code',
      ...['restic', ...args],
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
  // Les signatures ne sont pas sauvegardées (D-88) : une machine vierge n'a pas ce volume, deploy.sh le remplit.
  removeAntivirusVolumes();
}

/**
 * Vrai une fois que cette exécution a vérifié que les volumes de l'antivirus n'existaient pas : seuls ceux qu'elle a
 * créés sont effacés (jamais le volume d'une instance, ni celui d'une autre répétition que la garde a refusé).
 */
const antivirus = { ownsVolumes: false };

function removeAntivirusVolumes(): void {
  if (!antivirus.ownsVolumes) return;
  for (const volume of [SIGNATURES_VOLUME, CLAMD_TMP_VOLUME]) {
    run('docker', ['volume', 'rm', '-f', volume], { allowFail: true, capture: true });
  }
}

/**
 * Étapes 2 et 3 de docs/ops/restauration.md : extraction à part, des seuls fichiers de NewGate, puis mise
 * en place par root, avec les mêmes commandes ; propriétaires et modes relevés comme le dit le document.
 * Rend le dossier de travail (<tmp>), qui contient encore le vidage : à effacer ensuite (removeWorkDir).
 */
function restoreFiles(ctx: Context): string {
  const tmp = workDir(ctx);
  for (const dir of [ctx.data, ctx.secrets, tmp]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Par étiquette : le même dépôt reçoit les copies des journaux, plus récentes.
  restic(
    ctx,
    [
      ...['restore', 'latest', '--tag', 'newgate', '--target', tmp],
      ...['--include', join(ctx.data, 'seaweedfs'), '--include', `${ctx.secrets}/newgate-*`],
      ...['--include', dumpFile(ctx)],
    ],
    [`${tmp}:${tmp}`],
  );
  asRoot(
    ctx,
    `set -eu
TMP=$0 DATA=$1 SECRETS=$2
mv "$TMP$DATA/seaweedfs" "$DATA/seaweedfs"
rm -r "$TMP$SECRETS/newgate-stalwart-tls"
mv "$TMP$SECRETS"/newgate-* "$SECRETS/"`,
    [tmp, ctx.data, ctx.secrets],
  );
  makeDataDirs(ctx);
  const owner = `${String(process.getuid?.() ?? 1000)}:${String(process.getgid?.() ?? 1000)}`;
  const stat = run(
    'sh',
    [
      '-c',
      `stat -c '%a %u:%g %n' "$0"/postgres "$0"/seaweedfs "$1"/newgate-*`,
      ctx.data,
      ctx.secrets,
    ],
    { capture: true },
  ).stdout;
  const wrong = unexpectedModes(stat, { data: owner, secrets: owner });
  if (wrong.length > 0) throw new RehearsalError(`après la mise en place :\n${wrong.join('\n')}`);
  return tmp;
}

const workDir = (ctx: Context): string => join(ctx.backup, 'restauration');
const dumpFile = (ctx: Context): string => join(ctx.backup, 'dump', 'newgate.sql');

/** Étape 6 : le dossier de travail (vidage et restes de restic, au nom de root) est effacé par root. */
function removeWorkDir(ctx: Context): void {
  if (existsSync(workDir(ctx))) asRoot(ctx, 'rm -rf "$0"', [workDir(ctx)]);
}

/** 9. restic restore, Postgres seul sur un dossier vide, rechargement du vidage, deploy.sh. */
function restore(ctx: Context): void {
  step('restauration (restic, psql, deploy.sh)');
  const tmp = restoreFiles(ctx);
  compose(ctx, ['up', '-d', '--wait', 'postgres']);
  const reload = run(
    'bash',
    [
      '-c',
      `docker exec -i newgate-postgres psql -U postgres -d postgres -q < '${tmp}${dumpFile(ctx)}'`,
    ],
    { capture: true },
  );
  // --clean recrée aussi le rôle postgres, qui existe déjà : seules ces erreurs sont attendues.
  const errors = reload.stderr
    .split('\n')
    .filter((line) => line.includes('ERROR'))
    .filter((line) => !/role "postgres" already exists|current user cannot be dropped/.test(line));
  if (errors.length > 0) throw new RehearsalError(`rechargement du vidage :\n${errors.join('\n')}`);
  deploy(ctx);
  removeWorkDir(ctx);
}

// ---------------------------------------------------------------- antivirus (D-88 à D-96)

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Contenus d'avant l'antivirus (D-93) : worker et `clamd` arrêtés, trois fichiers déposés, puis ramenés à l'état
 * d'une base migrée sans analyse (`pending`, aucune date de mise en file, aucun événement, rattrapage oublié). Le
 * prochain deploy.sh les met en file ; checkLegacy attend leurs verdicts.
 */
async function prepareLegacy(ctx: Context): Promise<string[]> {
  step('contenus d’avant l’antivirus : worker et clamd arrêtés');
  compose(ctx, ['stop', 'worker', 'clamd']);
  const token = await getToken('alice', ctx.userPassword);
  const parentId = await rootId(token);
  for (const name of LEGACY_NAMES) {
    await putFile(token, parentId, name, Buffer.from(`ancien contenu ${name}\n`));
  }
  const names = LEGACY_NAMES.map((name) => `'${name}'`).join(', ');
  const ids = newgateSql(`select blob_id from drive.nodes where name in (${names}) order by name`)
    .split('\n')
    .filter(Boolean);
  if (ids.length !== LEGACY_NAMES.length) {
    throw new RehearsalError(
      `${String(ids.length)} contenus d’avant l’antivirus au lieu de ${String(LEGACY_NAMES.length)}`,
    );
  }
  newgateSql(legacySql(ids));
  const list = ids.map((id) => `'${id}'`).join(', ');
  const orphans = newgateSql(
    `select count(*) from drive.blobs where blob_id in (${list}) and scan_status = 'pending' and scan_queued_at is null`,
  );
  if (orphans !== String(ids.length)) {
    throw new RehearsalError(
      `contenus d’avant l’antivirus mal préparés : ${orphans}/${String(ids.length)}`,
    );
  }
  return ids;
}

/** Après deploy.sh (qui a lancé le rattrapage et démarré clamd puis le worker) : tous les contenus ont un verdict. */
async function checkLegacy(ctx: Context, ids: readonly string[]): Promise<void> {
  step('rattrapage de l’antivirus par deploy.sh (D-93)');
  const list = ids.map((id) => `'${id}'`).join(', ');
  await until('verdicts du rattrapage', () => {
    const statuses = newgateSql(
      `select string_agg(scan_status, ',' order by blob_id) from drive.blobs where blob_id in (${list})`,
    );
    return Promise.resolve(
      statuses.split(',').every((status) => status === 'clean') ? statuses : undefined,
    );
  });
  const unqueued = newgateSql(
    `select count(*) from drive.blobs where blob_id in (${list}) and scan_queued_at is null`,
  );
  if (unqueued !== '0')
    throw new RehearsalError(`${unqueued} contenu(s) du rattrapage sans date de mise en file`);
  ctx.summary.push(
    `- rattrapage : ${String(ids.length)} contenus d’avant l’antivirus (sans événement), mis en file par deploy.sh, tous clean`,
  );
}

/**
 * `clamd` arrêté pendant un dépôt (D-91) : le contenu reste `pending` (jamais clean), la file des échecs reste vide
 * (la reprise est espacée), `admin health` ne répond 1 qu'au-delà de 10 minutes (l'horloge est « injectée » : la
 * date de mise en file est reculée), puis `clamd` revient et le contenu devient `clean` sans intervention.
 */
async function rehearseClamdOutage(ctx: Context): Promise<void> {
  step('clamd arrêté pendant un dépôt (D-91)');
  compose(ctx, ['stop', 'clamd']);
  const token = await getToken('alice', ctx.userPassword);
  await putFile(token, await rootId(token), OUTAGE_NAME, Buffer.from('déposé sans antivirus\n'));
  await sleep(8000);
  const waiting = await nodeNamed(token, OUTAGE_NAME);
  if (waiting.scan?.status !== 'pending') {
    throw new RehearsalError(
      `contenu déposé sans clamd : ${waiting.scan?.status ?? 'sans statut'}, pending attendu`,
    );
  }
  const failed = admin(ctx, ['events', 'failed', 'list', '--module', 'drive'], true);
  if (failed.status !== 0 || failed.stdout.trim() !== '') {
    throw new RehearsalError(
      `file des échecs non vide après un arrêt de clamd :\n${failed.stdout}${failed.stderr}`,
    );
  }
  const quiet = admin(ctx, ['health'], true);
  if (quiet.status !== 0)
    throw new RehearsalError(
      `admin health avant 10 min : code ${String(quiet.status)}\n${quiet.stderr}`,
    );

  const blobId = newgateSql(`select blob_id from drive.nodes where name = '${OUTAGE_NAME}'`);
  newgateSql(agedQueueSql(blobId, 11));
  const late = admin(ctx, ['health'], true);
  if (late.status !== 1 || !late.stderr.includes('attendent leur analyse')) {
    throw new RehearsalError(
      `admin health au-delà de 10 min : code ${String(late.status)} au lieu de 1\n${late.stderr}`,
    );
  }

  compose(ctx, ['up', '-d', '--wait', '--wait-timeout', '300', 'clamd']);
  await until(
    'verdict après le retour de clamd',
    async () => ((await nodeNamed(token, OUTAGE_NAME)).scan?.status === 'clean' ? true : undefined),
    480_000,
  );
  const after = admin(ctx, ['health'], true);
  const queue = admin(ctx, ['events', 'failed', 'list', '--module', 'drive'], true);
  if (after.status !== 0 || queue.stdout.trim() !== '') {
    throw new RehearsalError(
      `après le retour de clamd : health ${String(after.status)}\n${after.stderr}${queue.stdout}`,
    );
  }
  ctx.summary.push(
    '- clamd arrêté pendant un dépôt : contenu pending, aucune entrée dans la file des échecs, `admin health` répond 1 au-delà de 10 min (date de mise en file reculée) puis 0 ; clean au retour de clamd',
  );
}

/**
 * Effacement différé (D-92) : la base est déjà vidée (pg_dumpall) ; la corbeille d'alice est vidée, le worker passe,
 * et l'objet est toujours dans S3, son effacement attendant 48 h. La copie de S3 qui suit contient donc ce que la
 * base sauvegardée cite : verify-storage ne le signalera pas manquant après la restauration.
 */
async function emptyTrashAfterDump(ctx: Context): Promise<void> {
  step('effacement différé : corbeille vidée entre le vidage de la base et la copie de S3 (D-92)');
  const [tenantId, blobId] = newgateSql(
    `select tenant_id || ' ' || blob_id from drive.nodes where name = '${TRASH_NAME}'`,
  ).split(' ');
  if (tenantId === undefined || blobId === undefined)
    throw new RehearsalError(`« ${TRASH_NAME} » sans contenu`);
  const token = await getToken('alice', ctx.userPassword);
  await api(token, 'DELETE', `/drive/nodes/${(await nodeNamed(token, TRASH_NAME)).nodeId}`);
  const { deleted } = (await api(token, 'DELETE', '/drive/trash')) as { deleted: number };
  if (deleted !== 1)
    throw new RehearsalError(`corbeille vidée : ${String(deleted)} élément(s) au lieu de 1`);
  // Le worker réclame ce qui est livrable : l'effacement, différé de 48 h, ne l'est pas.
  await sleep(5000);
  const deferred = newgateSql(
    `select count(*) from drive.outbox where type = 'drive.blobs.discarded' and failed_at is null and available_at > now() + interval '47 hours'`,
  );
  if (Number(deferred) < 1)
    throw new RehearsalError('effacement non différé de 48 h dans l’outbox');
  const listed = run('docker', ['exec', '-i', 'newgate-seaweedfs', 'weed', 'shell'], {
    capture: true,
    input: `fs.ls /buckets/newgate/t/${tenantId}/drive/\nexit\n`,
  }).stdout;
  if (!listed.includes(blobId)) throw new RehearsalError(`objet ${blobId} déjà effacé de S3`);
  ctx.summary.push(
    '- effacement différé : corbeille vidée après le vidage de la base, l’objet est encore dans S3 (effacement dans 48 h)',
  );
}

/** Nom des réseaux de la stack d'un conteneur, triés. */
const networksOf = (container: string): string[] =>
  run(
    'docker',
    [
      'inspect',
      '--format',
      '{{range $name, $v := .NetworkSettings.Networks}}{{println $name}}{{end}}',
      container,
    ],
    {
      capture: true,
    },
  )
    .stdout.split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .sort();

/** Un service de la stack : son nom, son port et ses adresses sur tous ses réseaux. */
const serviceAt = (container: string, port: number) => ({
  container,
  port,
  addresses: run(
    'docker',
    [
      ...['inspect', '--format'],
      '{{range .NetworkSettings.Networks}}{{println .IPAddress}}{{end}}',
      container,
    ],
    { capture: true },
  )
    .stdout.split('\n')
    .map((ip) => ip.trim()),
});

/**
 * Isolement de l'antivirus (D-88) : depuis le réseau de `clamd`, ni Internet, ni Postgres, ni S3, ni Keycloak, ni
 * Stalwart, ni core ; `freshclam`, seul à sortir, n'est que sur `scan-out` et ne joint aucun service. En CI, avec le
 * pare-feu de l'hôte (scan-host.sh install) : seul TCP 443 sort de `scan-out`, jamais vers une adresse privée ni
 * l'hôte. Puis `freshclam` est arrêté, comme le dit D-96 : il n'a rien téléchargé, et ne le fera pas.
 */
function checkScanIsolation(ctx: Context): void {
  step('isolement de l’antivirus (D-88)');
  const project = basename(ctx.stack);
  const [scan, scanOut] = [`${project}_scan`, `${project}_scan-out`];
  const internal = (network: string) =>
    run('docker', ['network', 'inspect', '--format', '{{.Internal}}', network], {
      capture: true,
    }).stdout.trim();
  if (internal(scan) !== 'true') throw new RehearsalError(`réseau ${scan} non interne`);
  if (internal(scanOut) !== 'false')
    throw new RehearsalError(`réseau ${scanOut} interne : freshclam ne sortirait pas`);
  for (const [container, expected] of [
    ['newgate-clamd', scan],
    ['newgate-freshclam', scanOut],
  ] as const) {
    const networks = networksOf(container);
    if (networks.join() !== expected) {
      throw new RehearsalError(`${container} sur ${networks.join(', ')} au lieu de ${expected}`);
    }
  }
  if (!networksOf('newgate-worker').includes(scan))
    throw new RehearsalError(`worker absent de ${scan}`);

  const reachable = (from: string, targets: readonly TcpTarget[]) => {
    const open = tcpReach(from, targets);
    return targets.filter((_, i) => open[i] === true).map((target) => target.join(':'));
  };
  const services = editorTargets([
    serviceAt('newgate-postgres', 5432),
    serviceAt('newgate-seaweedfs', 8333),
    serviceAt('newgate-keycloak', 8080),
    serviceAt('newgate-stalwart', 8080),
    serviceAt('newgate-core', 3000),
  ]);
  // Contrôles positifs : le worker joint clamd, core joint Postgres, un voisin joint Internet.
  if (reachable('container:newgate-worker', [['newgate-clamd', 3310]]).length !== 1) {
    throw new RehearsalError('sonde inopérante : le worker ne joint pas clamd');
  }
  if (!reachable('container:newgate-core', [['newgate-postgres', 5432]]).length) {
    throw new RehearsalError('sonde inopérante : core ne joint pas Postgres');
  }
  const internet: TcpTarget[] = [
    ['1.1.1.1', 443],
    ['example.com', 443],
  ];
  if (reachable(EDGE_NETWORK, internet).length !== internet.length) {
    throw new RehearsalError(`sonde inopérante : Internet injoignable depuis ${EDGE_NETWORK}`);
  }
  const fromClamd = reachable('container:newgate-clamd', [...services, ...internet]);
  if (fromClamd.length > 0) throw new RehearsalError(`clamd joint ${fromClamd.join(', ')}`);
  const fromFreshclam = reachable('container:newgate-freshclam', services);
  if (fromFreshclam.length > 0)
    throw new RehearsalError(`freshclam joint ${fromFreshclam.join(', ')}`);
  ctx.summary.push(
    `- clamd (réseau interne seul) ne joint ni Internet, ni Postgres, ni S3, ni Keycloak, ni Stalwart, ni core (${String(services.length + internet.length)} accès essayés, par nom et par adresse) ; freshclam, seul sur scan-out, ne joint aucun service`,
  );

  if (withFirewall) checkScanFirewall(ctx, scanOut);
  else {
    const notice =
      '- **non vérifié ici** : le pare-feu de la sortie de freshclam (80 et 53 fermés, 443 ouvert ; root requis, la CI le fait)';
    console.log(notice);
    ctx.summary.push(notice);
  }
  compose(ctx, ['stop', 'freshclam']);
  const running = compose(ctx, ['ps', '--status', 'running', '-q', 'freshclam'], {
    capture: true,
  }).stdout.trim();
  if (running !== '') throw new RehearsalError('freshclam tourne encore');
  ctx.summary.push('- freshclam arrêté, sans avoir téléchargé de signatures (miroir injoignable)');
}

/** Pare-feu de `scan-out`, installé comme sur le serveur : la sortie de `freshclam` se limite à TCP 443. */
function checkScanFirewall(ctx: Context, scanOut: string): void {
  const reach = (targets: readonly TcpTarget[]) => tcpReach('container:newgate-freshclam', targets);
  const gateway = run(
    'docker',
    ['network', 'inspect', '--format', '{{(index .IPAM.Config 0).Gateway}}', scanOut],
    { capture: true },
  ).stdout.trim();
  const targets = [
    ['1.1.1.1', 80],
    ['1.1.1.1', 53],
    ['1.1.1.1', 443],
  ] as const;
  const before = reach(targets);
  if (before.includes(false))
    throw new RehearsalError(`sonde de sortie inopérante avant le pare-feu : ${String(before)}`);
  run('sudo', ['sh', join(ctx.stack, 'scan-host.sh'), 'install']);
  run('sudo', ['sh', join(ctx.stack, 'scan-host.sh'), 'check']);
  // La minuterie de santé tournerait en même temps que la répétition (elle redémarrerait clamd au mauvais moment).
  run('sudo', ['systemctl', 'stop', 'newgate-scan-health.timer']);
  const after = reach(targets);
  if (after.join() !== 'false,false,true') {
    throw new RehearsalError(`sortie de freshclam (80, 53, 443) : ${String(after)}`);
  }
  // Non-régression seulement, pas une preuve : ces cibles n'ont pas de témoin ouvert (en général rien n'écoute sur
  // l'hôte, et ces adresses privées ne sont pas routées ici). Que le pare-feu refuse l'hôte et les adresses privées est prouvé
  // par tools/ops/stack/scan.test.ts, qui charge les vraies règles dans un espace réseau isolé, avec un témoin sans
  // filtre.
  const closed: TcpTarget[] = [
    [gateway, 22],
    [gateway, 443],
    ['10.0.0.1', 443],
    ['192.168.50.1', 443],
    ['100.64.0.1', 443],
    ['169.254.169.254', 443],
  ];
  const open = reach(closed).flatMap((ok, i) => (ok ? [closed[i]?.join(':') ?? ''] : []));
  if (open.length > 0)
    throw new RehearsalError(`freshclam joint ${open.join(', ')} malgré le pare-feu`);
  ctx.summary.push(
    '- sortie de freshclam, pare-feu chargé par `scan-host.sh install` (table vérifiée par `check`) : 80 et 53 vers l’extérieur fermés, 443 ouvert. Le refus de l’hôte et des adresses privées est prouvé par `tools/ops/stack/scan.test.ts` (vraies règles, espace réseau isolé, témoin sans filtre), pas ici',
  );
}

/** Réponse de `clamd` à un EICAR par INSTREAM, depuis son propre espace réseau (vide s'il ne répond pas). */
const instreamReply = (): string =>
  parseInstreamReply(
    run(
      'docker',
      [
        ...['run', '--rm', '--network', 'container:newgate-clamd', '-e', 'PAYLOAD_B64'],
        ...['-e', 'CLAMD_HOST=127.0.0.1', '-e', 'CLAMD_PORT=3310'],
        ...['--entrypoint', 'node', imageOf('newgate-core'), '-e', INSTREAM_PROBE],
      ],
      { capture: true, env: { PAYLOAD_B64: eicar().toString('base64') } },
    ).stdout,
  );

const canaryStatus = (): number | null =>
  run('docker', ['exec', 'newgate-clamd', 'sh', '/usr/local/bin/canary.sh'], {
    capture: true,
    allowFail: true,
  }).status;

/**
 * Rechargement raté (fait 3 de docs/notes/clamav-pdfjs-1.3.md) : un fichier de signatures coupé, RELOAD : clamd reste
 * vivant sans moteur (INSTREAM en ERROR, canari en échec). La santé de l'hôte (scan-host.sh health), qui est la
 * seule à pouvoir le réparer, le redémarre : sans cela, la tâche échoue.
 */
async function rehearseFailedReload(ctx: Context): Promise<void> {
  step('rechargement raté des signatures : la santé redémarre clamd (D-88, fait 3)');
  if (canaryStatus() !== 0) throw new RehearsalError('canari de clamd en échec avant l’essai');
  const hdb = readFileSync(join(signaturesDir(ctx), 'newgate-eicar.hdb'), 'utf8');
  run(
    'docker',
    [
      ...[
        'run',
        '--rm',
        '--network',
        'none',
        '--read-only',
        '--cap-drop',
        'ALL',
        '--user',
        '100:101',
      ],
      ...['-e', 'CUT', '-v', `${SIGNATURES_VOLUME}:/var/lib/clamav`],
      ...[
        '--entrypoint',
        'sh',
        CLAMAV_IMAGE,
        '-c',
        'printf %s "$CUT" > /var/lib/clamav/newgate-eicar.hdb',
      ],
    ],
    { capture: true, env: { CUT: cutSignature(hdb) } },
  );
  run(
    'docker',
    ['exec', 'newgate-clamd', 'sh', '-c', "printf 'nRELOAD\\n' | nc -w 5 127.0.0.1 3310"],
    {
      capture: true,
    },
  );
  const reply = await until('INSTREAM en ERROR après le rechargement', () => {
    const answer = instreamReply();
    return Promise.resolve(/ERROR/.test(answer) ? answer : undefined);
  });
  if (canaryStatus() === 0) throw new RehearsalError('canari de clamd réussi sans moteur');
  // Un fichier lisible de nouveau (freshclam l'écrirait ainsi) ; clamd, lui, ne se répare pas sans redémarrage.
  writeSignatures(ctx);
  const health = run(join(ctx.stack, 'scan-host.sh'), ['health'], {
    cwd: ctx.stack,
    capture: true,
    allowFail: true,
    env: { ...DEPLOY_ENV, NEWGATE_SCAN_RETRY_SECONDS: '0' },
  });
  if (!health.stderr.includes('redémarrage')) {
    throw new RehearsalError(
      `scan-host.sh health (code ${String(health.status)}) n’a pas redémarré clamd :\n${health.stderr}`,
    );
  }
  await until(
    'canari de clamd après le redémarrage',
    () => Promise.resolve(canaryStatus() === 0 && /FOUND/.test(instreamReply()) ? true : undefined),
    180_000,
  );
  // Plus rien à réparer. Sans root, `health` ne peut pas lire la table nft : le pare-feu (« 1 problème(s) ») est le
  // seul écart attendu, en CI aussi, où il est vérifié à part par `sudo scan-host.sh check` (checkScanFirewall).
  const calm = run(join(ctx.stack, 'scan-host.sh'), ['health'], {
    cwd: ctx.stack,
    capture: true,
    allowFail: true,
    env: { ...DEPLOY_ENV, NEWGATE_SCAN_RETRY_SECONDS: '0' },
  });
  const mismatch = calmHealthMismatch(calm);
  if (mismatch !== undefined) {
    throw new RehearsalError(
      `scan-host.sh health après la réparation (${mismatch}) :\n${calm.stderr}`,
    );
  }
  ctx.summary.push(
    `- rechargement raté (signatures coupées, RELOAD) : INSTREAM répond « ${reply} », canari en échec ; scan-host.sh health redémarre clamd, qui analyse de nouveau`,
  );
}

async function rehearse(ctx: Context): Promise<void> {
  // Un volume de l'antivirus qui n'est pas celui de cette répétition (reste d'un essai, instance sur la machine)
  // porterait des signatures officielles : refus plutôt que d'y toucher, et de l'effacer au nettoyage.
  for (const volume of [SIGNATURES_VOLUME, CLAMD_TMP_VOLUME]) {
    if (
      run('docker', ['volume', 'inspect', volume], { capture: true, allowFail: true }).status === 0
    ) {
      throw new RehearsalError(
        `le volume ${volume} existe déjà : reste d'une répétition ? docker volume rm ${volume}`,
      );
    }
  }
  antivirus.ownsVolumes = true;
  const digests = publishLocalImages(ctx);
  deployFresh(ctx, digests);
  createTenants(ctx);
  await uploadFiles(ctx);
  await uploadScanSamples(ctx);
  await uploadViewerSamples(ctx);
  await waitVerdicts(ctx, 'premiers dépôts');
  await checkVerdicts(ctx);
  const { dav: appPassword, token } = await createGroupware(ctx);
  // Le second deploy.sh (ouverture du mail) rattrape ces contenus et redémarre clamd et le worker.
  const legacy = plan.failures ? await prepareLegacy(ctx) : undefined;
  const carol = await openMail(ctx, token);
  if (legacy !== undefined) {
    await checkLegacy(ctx, legacy);
    await rehearseClamdOutage(ctx);
  }
  await exchangeMail(ctx, carol);
  const mailbox = mailboxLines(await arrangeMailbox(carol));
  const records = dnsRecords(ctx);
  // Attend pendant les étapes qui suivent ; lue avant d'effacer la machine.
  const stillIdle = plan.backup ? await idleSession(carol, 70_000) : undefined;

  step('verify-storage');
  const before = verifyStorage(ctx);
  const blobs = Number(newgateSql('select count(*) from drive.blobs'));
  if (before.status !== 0 || before.checked !== blobs || blobs < FILES.length) {
    throw new RehearsalError(
      `verify-storage avant sauvegarde : ${JSON.stringify(before)} pour ${String(blobs)} contenus`,
    );
  }
  ctx.summary.push(
    `- verify-storage: ${String(before.checked)}/${String(blobs)} contenus (dont ${String(FILES.length)} fichiers de la répétition)`,
  );

  measureMemory(ctx);
  await rehearseCoreRestart(ctx);
  const document = await writeDocument(ctx);
  // Le contenu du document, écrit par l'éditeur, a son verdict avant l'instantané : sinon l'instantané porterait
  // `pending` et la base sauvegardée `clean`.
  await waitVerdicts(ctx, 'document de l’éditeur');
  const deleted = stillIdle
    ? await rehearseBackup(ctx, { carol, mailbox, records, document, appPassword, stillIdle })
    : undefined;
  if (!plan.failures) return;
  await rehearseFailedReload(ctx);
  if (deleted === undefined) {
    // Les journaux complètent la sauvegarde de la nuit : fichiers et secrets en viennent.
    backupDatabase(ctx);
    backupFiles(ctx);
  }
  await rehearseJournals(ctx, carol, records, deleted === undefined ? [] : [deleted]);
  // En dernier : elle écrit des contenus que la sauvegarde n'a pas.
  await checkDocument(ctx, document);
  await rehearseIncident(ctx, document);
  await rehearseAccountCut(ctx, appPassword);
}

/** Comme dans la console de Keycloak, avec le compte de service des commandes d'administration. */
function setEnabledInKeycloak(ctx: Context, username: string, enabled: boolean): void {
  run(
    'docker',
    [
      ...['compose', 'run', '--rm', '--no-deps', '-T', '-l', 'traefik.enable=false'],
      ...['--entrypoint', 'bash', 'keycloak', '-s'],
    ],
    {
      cwd: ctx.stack,
      input: `set -eu
KC=/opt/keycloak/bin/kcadm.sh
$KC config credentials --server http://newgate-keycloak:8080 --realm newgate --client newgate-admin --secret "$NEWGATE_ADMIN_CLIENT_SECRET"
MEMBER=$($KC get users -r newgate -q username=${username} -q exact=true --fields id --format csv --noquotes)
$KC update "users/$MEMBER" -r newgate -s enabled=${String(enabled)}
`,
    },
  );
}

/** Coupure et rétablissement d'un compte (D-119), avec les vrais Keycloak et Stalwart. */
async function rehearseAccountCut(ctx: Context, device: AppPassword): Promise<void> {
  step('couper et rétablir un compte : account.sh (D-119)');
  const account = (action: string, name: string) =>
    run('sh', [join(ctx.stack, 'account.sh'), action, name]);
  const expectStatus = (what: string, actual: number, expected: number) => {
    if (actual !== expected) {
      throw new RehearsalError(`${what} : ${String(actual)}, attendu ${String(expected)}`);
    }
  };
  const me = async (token: string) =>
    (
      await https(REHEARSAL_HOSTS.app, 'GET', '/api/v1/me', {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      })
    ).status;

  // Bob, par l'appli : son jeton encore valide ne sert plus, et Keycloak n'en donne pas d'autre.
  const token = await getToken('bob', ctx.userPassword);
  expectStatus('API avant la coupure', await me(token), 200);
  account('disable', 'bob');
  expectStatus('API après la coupure, jeton encore valide', await me(token), 403);
  const refusal = await getToken('bob', ctx.userPassword).then(
    () => 'jeton donné',
    (error: unknown) => (error instanceof Error ? error.message : ''),
  );
  // 400 et non 401 (mot de passe faux) ni 5xx : c'est bien le compte désactivé que Keycloak refuse.
  if (!/ 400 .*Account disabled/.test(refusal)) {
    throw new RehearsalError(`connexion du compte coupé : ${refusal}`);
  }
  expectStatus(
    'API d’Alice pendant la coupure',
    await me(await getToken('alice', ctx.userPassword)),
    200,
  );
  account('enable', 'bob');
  expectStatus('API après le retour', await me(await getToken('bob', ctx.userPassword)), 200);

  // Bob encore, désactivé dans Keycloak seul : le rattrapage le coupe dans NewGate, et ne le rétablit pas.
  setEnabledInKeycloak(ctx, 'bob', false);
  const again = async () => me(await getToken('bob', ctx.userPassword));
  run('sh', [join(ctx.stack, 'account.sh'), 'sync']);
  const left = newgateSql(
    `select u.status || ' ' || m.status || ' ' || m.cut_pending from identity.users u
     join mail.accounts m using (tenant_id, user_id) where u.email like 'bob@%'`,
  ).trim();
  if (left !== 'disabled disabled false') {
    throw new RehearsalError(`rattrapage de bob : ${left}`);
  }
  setEnabledInKeycloak(ctx, 'bob', true);
  run('sh', [join(ctx.stack, 'account.sh'), 'sync']);
  expectStatus('API, rétabli dans Keycloak seul', await again(), 403);
  account('enable', 'bob');
  expectStatus('API après le second retour', await again(), 200);

  // Carol, par son téléphone : son mot de passe d'application est détruit, et le reste au retour.
  expectStatus('DAV avant la coupure', await davStatus(device), 207);
  account('disable', DAV_USER);
  expectStatus('DAV après la coupure', await davStatus(device), 401);
  account('enable', DAV_USER);
  expectStatus('DAV après le retour, ancien mot de passe', await davStatus(device), 401);
  ctx.summary.push(
    '- compte coupé par account.sh : API refusée avec un jeton encore valide, connexion refusée, appareil refusé ; rétabli ensuite ; désactivé dans Keycloak seul, coupé par le rattrapage',
  );
}

/**
 * Sauvegarde, machine vierge, restauration, puis contrôles de l'instance restaurée, isolements compris : ils valent
 * alors aussi pour une instance neuve. Rend l'écart de stockage provoqué, qui reste ensuite.
 */
async function rehearseBackup(
  ctx: Context,
  before: {
    carol: Credentials;
    mailbox: readonly string[];
    records: string;
    document: RehearsedDocument;
    appPassword: AppPassword;
    stillIdle: () => Promise<boolean>;
  },
): Promise<StorageIssue> {
  const { carol, mailbox, records, document, appPassword, stillIdle } = before;
  const snapshots: Record<Owner, Snapshot> = {
    alice: await snapshot(await getToken('alice', ctx.userPassword)),
    bob: await snapshot(await getToken('bob', ctx.userPassword)),
  };
  const deleted = deleteOneBlob();

  backupDatabase(ctx);
  await emptyTrashAfterDump(ctx);
  backupFiles(ctx);
  step('cas d’écart : un événement créé après la sauvegarde');
  const aliceToken = await getToken('alice', ctx.userPassword);
  await api(aliceToken, 'POST', '/calendar/events', {
    title: 'Après la sauvegarde',
    start: '2027-03-25T14:00:00',
    end: '2027-03-25T15:00:00',
    allDay: false,
    timeZone: EVENT_WINDOW.timeZone,
  });
  const lateEvents = await eventLines(aliceToken);
  if (!(await stillIdle())) throw new RehearsalError('session IMAP en attente coupée avant 70 s');
  ctx.summary.push(
    '- un client IMAP en attente (IDLE) reste connecté plus d’une minute par Traefik',
  );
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
    `- écart attendu signalé : ${deleted.blobId} manquant (verify-storage code 2, ${String(after.checked)} vérifiés) ; le contenu de la corbeille vidée après le vidage de la base n'y manque pas (effacement différé, D-92)`,
  );

  const health = await https(REHEARSAL_HOSTS.app, 'GET', '/health/ready');
  if (health.status !== 200) throw new RehearsalError(`/health/ready : ${String(health.status)}`);
  ctx.summary.push('- /health/ready : 200');

  for (const owner of Object.keys(ORGS) as Owner[]) {
    const after = await snapshot(await getToken(owner, ctx.userPassword));
    const KINDS = {
      files: 'fichiers',
      scans: 'statuts d’analyse',
      events: 'événements',
      contacts: 'contacts',
    } as const;
    for (const kind of Object.keys(KINDS) as (keyof typeof KINDS)[]) {
      const was = snapshots[owner][kind];
      const now = after[kind];
      if (fingerprint(now) !== fingerprint(was)) {
        throw new RehearsalError(
          `${KINDS[kind]} de ${owner} différents : ${JSON.stringify(compareListings(was, now))}`,
        );
      }
      ctx.summary.push(
        `- ${KINDS[kind]} de ${owner} identiques (${String(now.length)}, empreinte ${fingerprint(now).slice(0, 12)})`,
      );
    }
  }
  // L'EICAR reste refusé ; les fichiers sains, dont celui de la corbeille vidée, se téléchargent octet pour octet.
  await checkInfectedRefused(ctx);
  const cleanOfAlice =
    SCAN_SAMPLES.find((s) => s.owner === 'alice' && s.kind === 'clean')?.name ?? '';
  for (const name of [TRASH_NAME, cleanOfAlice]) await checkCleanDownload(ctx, name);
  ctx.summary.push(
    '- après restauration : l’EICAR est toujours refusé (409 file-infected), les fichiers sains se téléchargent à l’identique, dont celui de la corbeille vidée',
  );

  // L'écart provoqué : l'événement créé après la sauvegarde manque, et lui seul.
  const gap = compareListings(lateEvents, (await snapshot(aliceToken)).events);
  if (
    gap.missing.length !== 1 ||
    !gap.missing[0]?.includes('Après la sauvegarde') ||
    gap.extra.length > 0
  ) {
    throw new RehearsalError(`écart d'agenda attendu non signalé : ${JSON.stringify(gap)}`);
  }
  ctx.summary.push('- écart attendu signalé : l’événement créé après la sauvegarde manque');

  const dav = await davStatus(appPassword);
  if (dav !== 207) throw new RehearsalError(`DAV après restauration : ${String(dav)}`);
  ctx.summary.push('- le mot de passe d’application ouvre encore le DAV (PROPFIND 207)');

  await checkMailbox(ctx, carol, mailbox, records);
  await checkDocument(ctx, document);
  await checkViewer({
    https,
    token: (user) => getToken(user, ctx.userPassword),
    mailToken: () => signInCarol(ctx),
    nodeId: async (user, name) => (await nodeNamed(user, name)).nodeId,
    sql: newgateSql,
    run: (command, args) => run(command, args, { capture: true }),
    deliver: (lines) =>
      neighbourSmtp(EDGE_NETWORK, { host: 'newgate-rehearsal-traefik', port: 25, lines }),
    summary: ctx.summary,
    hstsSeconds: rehearsalInstance({ root: ctx.root, uid: 1000, gid: 1000 }).traefik.hstsSeconds,
    fail: (message) => {
      throw new RehearsalError(message);
    },
  });

  checkIsolation(ctx);
  checkEditorIsolation(ctx);
  checkFirewall(ctx);
  checkScanIsolation(ctx);
  return deleted;
}

const dnsRecords = (ctx: Context): string =>
  readFileSync(join(ctx.stack, 'dns-records.txt'), 'utf8');

/** Boîte de carol et clés DKIM après une restauration : le mot de passe « Mail » d'avant les ouvre. */
async function checkMailbox(
  ctx: Context,
  carol: Credentials,
  expected: readonly string[],
  records: string,
): Promise<void> {
  await checkCreatedAddress(carol);
  const now = mailboxLines(await readMailbox(carol));
  if (fingerprint(now) !== fingerprint(expected)) {
    throw new RehearsalError(
      `boîte de carol différente : ${JSON.stringify(compareListings(expected, now))}`,
    );
  }
  // Stalwart tire les clés publiques de ses clés privées : mêmes enregistrements, mêmes signatures.
  if (dnsRecords(ctx) !== records) {
    throw new RehearsalError(`enregistrements DNS différents :\n${dnsRecords(ctx)}`);
  }
  ctx.summary.push(
    `- boîte de carol identique (${String(now.length)} messages : dossiers, drapeaux, contenus), mot de passe « Mail », adresse créée dans l’appli et clés DKIM conservés`,
  );
}

/** wal-backup.sh comme sur le serveur, avec le restic de la répétition à la place de celui de l'hôte. */
function walBackup(ctx: Context, command: string): void {
  const bin = join(ctx.root, 'bin');
  const uid = `${String(process.getuid?.() ?? 1000)}:${String(process.getgid?.() ?? 1000)}`;
  const wal = join(ctx.data, 'wal');
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, 'restic'),
    `#!/bin/sh
exec docker run -i --rm --hostname repetition --user ${uid} -e RESTIC_PASSWORD -e RESTIC_REPOSITORY \\
  -e RESTIC_CACHE_DIR=/tmp/restic-cache -v '${join(ctx.backup, 'restic')}:/repo' -v '${wal}:${wal}' \\
  ${RESTIC_IMAGE} "$@"
`,
    { mode: 0o755 },
  );
  const env = join(ctx.root, 'restic.env');
  writeFileSync(env, `RESTIC_REPOSITORY=/repo\nRESTIC_PASSWORD=${ctx.resticPassword}\n`, {
    mode: 0o600,
  });
  run(join(ctx.stack, 'wal-backup.sh'), [command], {
    cwd: ctx.stack,
    env: {
      ...DEPLOY_ENV,
      NEWGATE_RESTIC_ENV: env,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
    },
  });
}

const postgres = (query: string): string =>
  run('docker', ['exec', 'newgate-postgres', 'psql', '-U', 'postgres', '-XtAc', query], {
    capture: true,
  }).stdout.trim();

/** Le journal en cours est clos, puis archivé par Postgres (au plus 5 minutes sur un vrai serveur). */
async function archiveCurrentJournal(): Promise<void> {
  const closed = postgres('select pg_walfile_name(pg_switch_wal())');
  const deadline = Date.now() + 60_000;
  while (postgres('select last_archived_wal from pg_stat_archiver') < closed) {
    if (Date.now() > deadline) throw new RehearsalError(`journal ${closed} jamais archivé`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

/**
 * 10. Perte du disque entre deux sauvegardes quotidiennes (D-82) : un message arrivé après la copie
 * complète, donc dans les seuls journaux, est là après la restauration.
 */
async function rehearseJournals(
  ctx: Context,
  carol: Credentials,
  records: string,
  expected: readonly StorageIssue[],
): Promise<void> {
  step('journaux : copie complète, message reçu ensuite, copie des journaux');
  walBackup(ctx, 'base');
  const subject = `apres la copie ${randomBytes(6).toString('hex')}`;
  const lines = delivery(
    carol.username,
    messageWithAttachment(carol.username, subject, randomBytes(50_000)),
  );
  neighbourSmtp(EDGE_NETWORK, { host: 'newgate-rehearsal-traefik', port: 25, lines });
  await waitForMessage(carol, subject);
  const mailbox = mailboxLines(await readMailbox(carol));
  await archiveCurrentJournal();
  walBackup(ctx, 'wal');

  wipe(ctx);
  step('restauration par les journaux');
  restoreFiles(ctx);
  walBackup(ctx, 'restore');
  removeWorkDir(ctx);
  deploy(ctx);
  await checkMailbox(ctx, carol, mailbox, records);
  ctx.summary.push('- le message reçu après la copie complète est revenu par les journaux');
  const storage = verifyStorage(ctx);
  if (JSON.stringify(storage.issues) !== JSON.stringify(expected)) {
    throw new RehearsalError(`verify-storage après les journaux : ${JSON.stringify(storage)}`);
  }
  // L'archivage continue sur la base restaurée.
  walBackup(ctx, 'base');
}

/** Services de NewGate sur le réseau proxy, et leur port d'écoute. */
const PROXIED = [
  ['web', 'newgate-web', 8080],
  ['core', 'newgate-core', 3000],
  ['keycloak', 'newgate-keycloak', 8080],
  ['stalwart', 'newgate-stalwart', 8080],
] as const;

/**
 * D-71 : un conteneur d'une autre stack, sur le réseau partagé, ne joint aucun service de NewGate, ni
 * par son nom ni par son adresse sur le réseau proxy (T21) ; aucun de ces services n'a de sortie
 * Internet. Chaque sonde a son contrôle positif, sans quoi un échec ne prouverait rien.
 */
function checkIsolation(ctx: Context): void {
  step('isolement du réseau proxy (D-71, T21)');
  const targets = PROXIED.flatMap(([name, container, port]) => {
    const ip = run(
      'docker',
      [
        'inspect',
        '--format',
        `{{(index .NetworkSettings.Networks "${PROXY_NETWORK}").IPAddress}}`,
        container,
      ],
      { capture: true },
    ).stdout.trim();
    if (ip === '') throw new RehearsalError(`${container} absent du réseau ${PROXY_NETWORK}`);
    return [
      { name, url: `http://${container}:${String(port)}/` },
      { name: `${name} (${ip})`, url: `http://${ip}:${String(port)}/` },
    ];
  });
  // Image de Stalwart (curl et sh), déjà sur la machine : un voisin quelconque.
  const image = run('docker', ['inspect', '--format', '{{.Config.Image}}', 'newgate-stalwart'], {
    capture: true,
  }).stdout.trim();
  const probeFrom = (network: string) =>
    parseNeighbourProbe(
      run(
        'docker',
        [
          'run',
          '--rm',
          '--network',
          network,
          '--entrypoint',
          '/bin/sh',
          image,
          '-c',
          neighbourProbe(targets, 'https://newgate-rehearsal-traefik:8443/'),
        ],
        { capture: true },
      ).stdout,
    );
  // Contrôle positif : depuis le réseau proxy, tous les accès répondent (noms, adresses et ports justes).
  const inside = probeFrom(PROXY_NETWORK);
  if (!inside.controlOk || inside.reached.length !== targets.length) {
    throw new RehearsalError(
      `sonde inopérante : depuis ${PROXY_NETWORK}, seuls ${inside.reached.join(', ')} répondent`,
    );
  }
  const outside = probeFrom(EDGE_NETWORK);
  if (!outside.controlOk) {
    throw new RehearsalError(
      `sonde du voisin inopérante : Traefik injoignable depuis ${EDGE_NETWORK}`,
    );
  }
  if (outside.reached.length > 0) {
    throw new RehearsalError(`un voisin sur ${EDGE_NETWORK} joint : ${outside.reached.join(', ')}`);
  }
  ctx.summary.push(
    `- un voisin sur le réseau partagé joint Traefik, et aucun des ${String(targets.length)} accès directs à NewGate, tous ouverts depuis le réseau proxy (T21)`,
  );

  // Sortie Internet : curl dans l'espace réseau de chaque service ; contrôle positif depuis edge.
  const egress = (network: string) =>
    run(
      'docker',
      [
        'run',
        '--rm',
        '--network',
        network,
        '--entrypoint',
        'curl',
        image,
        '-s',
        '-m',
        '5',
        '-o',
        '/dev/null',
        'http://1.1.1.1/',
      ],
      { capture: true, allowFail: true },
    ).status;
  if (egress(EDGE_NETWORK) !== 0) {
    throw new RehearsalError(
      `sonde de sortie inopérante : Internet injoignable depuis ${EDGE_NETWORK}`,
    );
  }
  // Stalwart a une sortie, filtrée : checkFirewall.
  const closed = PROXIED.filter(([name]) => name !== 'stalwart');
  for (const [name, container] of closed) {
    const status = egress(`container:${container}`);
    if (status === 0) throw new RehearsalError(`${name} a une sortie Internet`);
    // 125 à 127 : docker run ou curl en échec, ce qui ne prouve rien sur le réseau.
    if (status === null || status >= 125) {
      throw new RehearsalError(`sonde de sortie de ${name} inopérante (code ${String(status)})`);
    }
  }
  ctx.summary.push(
    `- aucun des ${String(closed.length)} autres services exposés n’a de sortie Internet (Internet joint depuis le réseau partagé)`,
  );
}

/** Essais de connexion TCP : un booléen par cible. */
const TCP_PROBE = `
const net = require('node:net');
const targets = JSON.parse(process.env.TARGETS);
Promise.all(targets.map(([host, port]) => new Promise((done) => {
  const socket = net.connect({ host, port, timeout: 5000 });
  socket.once('connect', () => { socket.destroy(); done(true); });
  for (const event of ['timeout', 'error']) socket.once(event, () => { socket.destroy(); done(false); });
}))).then((out) => console.log(JSON.stringify(out)));
`;

type TcpTarget = readonly [string, number];

/** Pour chaque cible, vrai si la connexion s'ouvre depuis ce réseau. */
const tcpReach = (network: string, targets: readonly TcpTarget[]): boolean[] =>
  JSON.parse(
    run(
      'docker',
      [
        ...['run', '--rm', '--network', network, '-e', 'TARGETS'],
        ...['--entrypoint', 'node', imageOf('newgate-core'), '-e', TCP_PROBE],
      ],
      { capture: true, env: { TARGETS: JSON.stringify(targets) } },
    ).stdout,
  ) as boolean[];

/**
 * D-85 : l'éditeur, qu'on suppose compromis un jour, ne joint que core et web. Sonde dans son espace
 * réseau ; chaque cible est d'abord jointe d'ailleurs, sans quoi un échec ne prouverait rien.
 */
function checkEditorIsolation(ctx: Context): void {
  step('isolement de l’éditeur (D-85)');
  const service = serviceAt;
  const reachable = (from: string, targets: readonly TcpTarget[]) => {
    const open = tcpReach(from, targets);
    return targets.filter((_, i) => open[i] === true).map((target) => target.join(':'));
  };
  const internet: TcpTarget[] = [
    ['1.1.1.1', 443],
    ['example.com', 443],
  ];
  const services = editorTargets([
    service('newgate-postgres', 5432),
    service('newgate-seaweedfs', 8333),
    service('newgate-keycloak', 8080),
    service('newgate-stalwart', 8080),
    service('newgate-stalwart-issuer', 8080),
  ]);
  const traefik = editorTargets([service('newgate-rehearsal-traefik', 8443)]);

  // Contrôles positifs : core joint les services, un voisin joint Internet et Traefik.
  const fromCore = reachable('container:newgate-core', services);
  for (const name of ['postgres', 'seaweedfs', 'keycloak', 'stalwart', 'stalwart-issuer']) {
    if (!fromCore.some((target) => target.startsWith(`newgate-${name}:`))) {
      throw new RehearsalError(`sonde inopérante : core ne joint pas newgate-${name}`);
    }
  }
  const fromEdge = reachable(EDGE_NETWORK, [...internet, ...traefik]);
  if (!internet.every((target) => fromEdge.includes(target.join(':'))) || fromEdge.length < 3) {
    throw new RehearsalError(`sonde inopérante : ${EDGE_NETWORK} ne joint que ${fromEdge.join()}`);
  }

  const own: TcpTarget[] = [
    ['newgate-core', 3000],
    ['newgate-web', 8081],
  ];
  const closed = [...services, ...traefik, ...internet];
  const reached = reachable('container:newgate-collabora', [...own, ...closed]);
  if (reached.join() !== own.map((target) => target.join(':')).join()) {
    throw new RehearsalError(`l'éditeur joint ${reached.join(', ')} ; attendu : core et web seuls`);
  }
  ctx.summary.push(
    `- l’éditeur ne joint que core et web : Internet, Traefik, Postgres, S3, Keycloak et Stalwart fermés (${String(closed.length)} accès essayés, par nom et par adresse)`,
  );
}

/** Sortie du mail (D-73) : pare-feu installé comme sur le serveur, puis essais depuis Stalwart. */
function checkFirewall(ctx: Context): void {
  step('sortie du mail : pare-feu (D-73)');
  if (!withFirewall) {
    const notice =
      '- **non vérifié ici** : le pare-feu de la sortie du mail (root requis ; la CI le fait)';
    console.log(notice);
    ctx.summary.push(notice);
    return;
  }
  const reach = (targets: readonly TcpTarget[]) => tcpReach('container:newgate-stalwart', targets);
  // 80 : hors des ports permis ; 443 : témoin ; passerelle : l'hôte lui-même (SSH) ; Traefik par edge.
  const targets = [
    ['1.1.1.1', 80],
    ['1.1.1.1', 53],
    ['1.1.1.1', 443],
  ] as const;
  const before = reach(targets);
  if (before.includes(false)) {
    throw new RehearsalError(`sonde de sortie inopérante avant le pare-feu : ${String(before)}`);
  }
  run('sudo', ['sh', join(ctx.stack, 'mail-host.sh'), 'install']);
  run('sudo', ['sh', join(ctx.stack, 'mail-host.sh'), 'check']);
  const after = reach(targets);
  if (after.join() !== 'false,false,true') {
    throw new RehearsalError(`sortie de Stalwart (80, 53, 443) : ${String(after)}`);
  }
  ctx.summary.push('- sortie de Stalwart : 80 et 53 fermés, 443 ouvert (mail-host.sh install)');
}

function removeFirewall(): void {
  if (!withFirewall) return;
  const units = [
    'newgate-mail-maintain.timer',
    'newgate-mail-space.timer',
    'newgate-mail-firewall.service',
    'newgate-scan-health.timer',
    'newgate-scan-shared.timer',
    'newgate-scan-firewall.service',
  ];
  run('sudo', ['systemctl', 'disable', '--now', ...units], { allowFail: true, capture: true });
  for (const unit of [
    ...units,
    'newgate-mail-maintain.service',
    'newgate-mail-space.service',
    'newgate-scan-health.service',
    'newgate-scan-shared.service',
  ]) {
    run('sudo', ['rm', '-f', `/etc/systemd/system/${unit}`], { allowFail: true, capture: true });
  }
  run('sudo', ['systemctl', 'daemon-reload'], { allowFail: true, capture: true });
  for (const table of ['newgate_mail', 'newgate_scan']) {
    run('sudo', ['nft', 'delete', 'table', 'inet', table], { allowFail: true, capture: true });
  }
}

function teardown(ctx: Context): void {
  if (keep) {
    console.log(`\nNEWGATE_REHEARSAL_KEEP=1 : tout reste en place (${ctx.root}).`);
    return;
  }
  step('nettoyage');
  removeFirewall();
  // Sans dossier de stack (échec avant le rendu), docker ne se lancerait pas et masquerait l'erreur.
  if (existsSync(ctx.stack)) {
    run('docker', ['compose', '--profile', 'admin', 'down', '--remove-orphans'], {
      cwd: ctx.stack,
      allowFail: true,
      capture: true,
    });
  }
  removeAntivirusVolumes();
  run('docker', ['compose', '-f', TRAEFIK_COMPOSE, 'down'], { allowFail: true, capture: true });
  run('docker', ['rm', '-f', REGISTRY_CONTAINER], { allowFail: true, capture: true });
  try {
    removeWorkDir(ctx);
  } catch (error) {
    console.error(error);
  }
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
    secondFactor: {},
    certificate: wildcardCertificate('rehearsal.test'),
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
    await traefikAgent.close();
    await editorAgent.close();
  }
  const text = ctx.summary.join('\n');
  console.log(`\n${text}`);
  if (process.env.GITHUB_STEP_SUMMARY !== undefined) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  }
  return status;
}

process.exit(await main());
