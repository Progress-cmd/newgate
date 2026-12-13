// Stalwart dans la pile de dev (D-63, D-66, D-69) : émetteur statique, base, plan, sondes.
// Les secrets sont des valeurs de développement (`dev-…`) ; la clé de signature est générée sur le
// poste, dans infra/compose/.local (ignoré par Git), et n'en sort jamais.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PUBLISHED_STALWART_IMAGE, renderStalwartPlan } from '@newgate/testing';
import { exportJWK, generateKeyPair, importJWK, SignJWT, type JWK } from 'jose';
import pg from 'pg';
import {
  COMPOSE_FILE,
  dev,
  DEV_TLS_DIR,
  LOCAL_DIR,
  ROOT,
  STALWART_SIGNING_KEY_FILE,
} from './dev-env.ts';

const env = (name: string, fallback: string): string => process.env[name] ?? fallback;

export const DEV_STALWART = {
  /** Émetteur des jetons dérivés : fichiers statiques servis par Caddy, jamais par core (D-69). */
  issuerUrl: 'http://127.0.0.1:18091',
  /** Unique écoute de Stalwart, en clair sur la boucle locale ; Caddy la publie sur l'hôte dav. */
  httpBind: '127.0.0.1:18090',
  /** Écoute d'administration du mode récupération, le temps d'appliquer le plan. */
  recoveryPort: 18092,
  /** Domaine technique des comptes (`<userId>@<domaine>`, arbitrage E6). */
  technicalDomain: 'dav.newgate.localhost',
  image: env('NEWGATE_STALWART_IMAGE', PUBLISHED_STALWART_IMAGE),
  dbPassword: env('NEWGATE_STALWART_DB_PASSWORD', 'dev-stalwart-db-password'),
  /** Audience et client des jetons dérivés (D-61). */
  audience: 'newgate-stalwart',
  clientId: 'newgate-core',
} as const;

/**
 * Chemins que le proxy transmet à Stalwart sur l'hôte dav ; tout le reste répond 404 au proxy
 * (D-63). Une entrée finie par `/` couvre tout le sous-arbre. Même liste pour Traefik (tâche 13).
 */
export const DAV_PATHS = [
  // Racines sans barre finale : Stalwart renvoie /.well-known/caldav vers /dav/cal.
  '/dav/cal',
  '/dav/card',
  '/dav/pal',
  '/dav/cal/',
  '/dav/card/',
  '/dav/pal/',
  '/.well-known/caldav',
  '/.well-known/carddav',
] as const;

/**
 * Autoconfiguration de Thunderbird (D-74) : seuls chemins transmis à Stalwart sur l'hôte
 * `autoconfig.<domaine>` ; le reste répond 404 au proxy. Même liste pour Traefik (tools/ops/stack).
 */
export const AUTOCONFIG_PATHS = [
  '/mail/config-v1.1.xml',
  '/.well-known/autoconfig/mail/config-v1.1.xml',
] as const;

/** Permissions qui traversent les comptes ou l'annuaire : jamais dans le rôle utilisateur. */
export const NEVER_GRANTED = [
  'davPrincipalAcl',
  'davPrincipalList',
  'davPrincipalMatch',
  'davPrincipalSearch',
  'davPrincipalSearchPropSet',
  'davCalAcl',
  'davCardAcl',
  'davCalCopy',
  'davCardCopy',
  'davCalFreeBusyQuery',
  'jmapPrincipalGet',
  'jmapPrincipalQuery',
  'jmapPrincipalGetAvailability',
  'jmapCalendarEventCopy',
  'jmapContactCardCopy',
  'davExpandProperty',
  'calendarAlarmsSend',
  'calendarSchedulingSend',
  'calendarSchedulingReceive',
] as const;

/**
 * Mail de la pile de dev (plan 2.2, tâche 4) : écoutes sur la boucle locale seulement, aux
 * ports que l'autoconfiguration annonce ; tout message non local part vers Mailpit (127.0.0.1:1025),
 * jamais vers Internet. Les règles par défaut de Stalwart reconnaissent l'entrée MX au port 25 : le 2525 de
 * dev se comporte comme une soumission (authentification exigée). Le comportement MX est
 * vérifié par le monde mail de test, sur le vrai port 25.
 */
export const DEV_MAIL = {
  binds: {
    smtp: '127.0.0.1:2525',
    submissions: '127.0.0.1:465',
    submission: '127.0.0.1:587',
    imaps: '127.0.0.1:993',
  },
  relay: { host: '127.0.0.1', port: 1025 },
  /** Domaine des adresses lisibles ; `autoconfig.newgate.localhost` sert l'autoconfiguration. */
  domain: 'newgate.localhost',
  /** Adresses par utilisateur Keycloak de dev, posées par `pnpm dev:mail:addresses`. */
  addresses: {
    'alice@acme.test': ['alice@newgate.localhost', 'contact@newgate.localhost'],
    'bob@globex.test': ['bob@newgate.localhost'],
  },
} as const;

/** Dossier du certificat dans le conteneur (DEV_TLS_DIR sur le poste). */
const CONTAINER_TLS_DIR = '/etc/newgate-dev-tls';

/** Un seul certificat, quel que soit le nombre de `pnpm dev:infra` : les autres sont retirés. */
function devCertificatePlan(): string {
  return JSON.stringify({
    '@type': 'reconcile',
    object: 'Certificate',
    matchOn: ['certificate'],
    value: {
      'cert-dev': {
        certificate: { '@type': 'File', filePath: `${CONTAINER_TLS_DIR}/server.pem` },
        privateKey: { '@type': 'File', filePath: `${CONTAINER_TLS_DIR}/server.key` },
      },
    },
  });
}

/** Relais de tout message non local vers Mailpit. */
function devRelayPlan(): string[] {
  return [
    JSON.stringify({
      '@type': 'upsert',
      object: 'MtaRoute',
      matchOn: ['name'],
      value: {
        'route-mailpit': {
          '@type': 'Relay',
          name: 'mailpit',
          description: 'Mailpit de la pile de dev',
          host: DEV_MAIL.relay.host,
          port: DEV_MAIL.relay.port,
          protocol: 'smtp',
          implicitTls: false,
        },
      },
    }),
    JSON.stringify({
      '@type': 'update',
      object: 'MtaOutboundStrategy',
      value: {
        route: {
          match: { 0: { if: 'is_local_domain(rcpt_domain)', then: "'local'" } },
          else: "'mailpit'",
        },
      },
    }),
  ];
}

/** Plan NDJSON de la pile de dev, rendu depuis le même modèle que la production (D-66). */
export function devStalwartPlan(): string {
  return [
    renderStalwartPlan({
      issuerUrl: DEV_STALWART.issuerUrl,
      technicalDomain: DEV_STALWART.technicalDomain,
      httpBind: DEV_STALWART.httpBind,
      mail: { binds: DEV_MAIL.binds, domains: [DEV_MAIL.domain] },
    }).trimEnd(),
    devCertificatePlan(),
    ...devRelayPlan(),
    '',
  ].join('\n');
}

export interface IssuerDocuments {
  discovery: Record<string, unknown>;
  jwks: { keys: Record<string, unknown>[] };
}

/** Découverte OIDC et JWKS publiés pour Stalwart : la seule clé publique, jamais `d` (D-69). */
export function issuerDocuments(issuerUrl: string, jwk: JWK): IssuerDocuments {
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.kid) {
    throw new Error('the issuer key must be an EC P-256 key with a kid');
  }
  return {
    discovery: {
      issuer: issuerUrl,
      jwks_uri: `${issuerUrl}/jwks.json`,
      // Stalwart ne lit que issuer et jwks_uri ; un émetteur réel publie aussi ces champs.
      authorization_endpoint: `${issuerUrl}/authorize`,
      token_endpoint: `${issuerUrl}/token`,
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['ES256'],
    },
    jwks: {
      keys: [
        { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, kid: jwk.kid, alg: 'ES256', use: 'sig' },
      ],
    },
  };
}

export interface Probe {
  url: string;
  /** Statut attendu, sans suivre les redirections. */
  expect: number;
}

/**
 * Sondes de la liste blanche (D-63, T8) : la liste atteint Stalwart (401 sans identifiants), le
 * reste s'arrête au proxy (404), y compris les chemins encodés, envoyés tels quels.
 */
export function davProbes(davBase: string, appBase: string): Probe[] {
  const blocked = [
    '/',
    '/jmap/',
    '/jmap/session',
    '/.well-known/jmap',
    '/dav/file/',
    '/dav/calendar',
    '/admin',
    '/account',
    '/api/',
    '/auth/token',
    '/healthz/live',
    '//jmap/session',
    '/dav/cal/../../jmap/session',
    '/dav/cal/%2e%2e/%2e%2e/jmap/session',
    '/dav/cal/..%2f..%2fjmap/session',
    '/dav/cal/%2e%2e%2f%2e%2e%2fjmap/session',
  ];
  return [
    ...blocked.map((path) => ({ url: `${davBase}${path}`, expect: 404 })),
    { url: `${davBase}/dav/cal`, expect: 401 },
    { url: `${davBase}/dav/card`, expect: 401 },
    { url: `${davBase}/dav/cal/`, expect: 401 },
    { url: `${davBase}/dav/card/`, expect: 401 },
    { url: `${appBase}/.well-known/caldav`, expect: 301 },
    { url: `${appBase}/.well-known/carddav`, expect: 301 },
  ];
}

/** Sondes de l'hôte autoconfig : la liste blanche répond, le reste s'arrête au proxy. */
export function autoconfigProbes(base: string): Probe[] {
  const blocked = [
    '/',
    '/mail/',
    '/mail/config-v1.1.xml/..%2f..%2fjmap/session',
    '/jmap/session',
    '/.well-known/jmap',
    '/.well-known/autoconfig/',
    '/dav/cal/',
    '/admin',
    '/api/',
  ];
  return [
    ...blocked.map((path) => ({ url: `${base}${path}`, expect: 404 })),
    ...AUTOCONFIG_PATHS.map((path) => ({ url: `${base}${path}`, expect: 200 })),
  ];
}

// --- Effets : appelés par stalwart-up.ts (pnpm dev:infra) et par smoke.ts. ---

const ISSUER_DIR = join(LOCAL_DIR, 'stalwart-issuer');
/** Clé privée de signature des jetons dérivés ; core la lit (NEWGATE_STALWART_TOKEN_KEY_FILE). */
export const SIGNING_KEY_FILE = STALWART_SIGNING_KEY_FILE;
/** Racine servie par Caddy sur `http://127.0.0.1:18091`. */
const PUBLIC_DIR = join(ISSUER_DIR, 'public');
const PLAN_FILE = join(LOCAL_DIR, 'stalwart-plan.ndjson');
const CONFIG_FILE = join(ROOT, 'infra', 'services', 'stalwart', 'config.json');

/**
 * Crée la clé de signature si elle manque (kid stable : Stalwart garde les clés en mémoire et
 * refuse un kid nouveau jusqu'à son redémarrage, D-69), puis réécrit les documents publics.
 */
export async function prepareIssuer(): Promise<{ kid: string; created: boolean }> {
  mkdirSync(join(PUBLIC_DIR, '.well-known'), { recursive: true });
  let created = false;
  if (!existsSync(SIGNING_KEY_FILE)) {
    const { privateKey } = await generateKeyPair('ES256', { extractable: true });
    const jwk = { ...(await exportJWK(privateKey)), kid: `dev-${randomUUID()}`, alg: 'ES256' };
    writeFileSync(SIGNING_KEY_FILE, `${JSON.stringify(jwk, null, 2)}\n`, { mode: 0o600 });
    created = true;
  }
  chmodSync(SIGNING_KEY_FILE, 0o600);
  const jwk = readSigningKey();
  const docs = issuerDocuments(DEV_STALWART.issuerUrl, jwk);
  writeFileSync(
    join(PUBLIC_DIR, '.well-known', 'openid-configuration'),
    `${JSON.stringify(docs.discovery, null, 2)}\n`,
  );
  writeFileSync(join(PUBLIC_DIR, 'jwks.json'), `${JSON.stringify(docs.jwks, null, 2)}\n`);
  return { kid: String(jwk.kid), created };
}

function readSigningKey(): JWK {
  return JSON.parse(readFileSync(SIGNING_KEY_FILE, 'utf8')) as JWK;
}

/** Jeton dérivé signé avec la clé de dev, comme core le fera (D-61). */
export async function signDerivedToken(sub: string, scope: string): Promise<string> {
  const jwk = readSigningKey();
  const key = await importJWK(jwk, 'ES256');
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: DEV_STALWART.issuerUrl,
    sub,
    aud: DEV_STALWART.audience,
    scope,
    client_id: DEV_STALWART.clientId,
    iat: now,
    exp: now + 60,
    jti: randomUUID(),
  })
    .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid: String(jwk.kid) })
    .sign(key);
}

/**
 * Rôle et base `stalwart` sur le Postgres de dev, de façon idempotente (le script d'init de
 * Postgres ne tourne qu'au premier démarrage du volume). La base est fermée aux autres rôles (G9).
 */
export async function ensureStalwartDatabase(): Promise<void> {
  const { host, port, superuser, superuserPassword } = dev.postgres;
  const client = new pg.Client({
    host,
    port,
    user: superuser,
    password: superuserPassword,
    database: 'postgres',
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  try {
    const role = await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'stalwart'");
    const password = client.escapeLiteral(DEV_STALWART.dbPassword);
    await client.query(
      role.rowCount === 0
        ? `CREATE ROLE stalwart LOGIN PASSWORD ${password}`
        : `ALTER ROLE stalwart LOGIN PASSWORD ${password}`,
    );
    const db = await client.query("SELECT 1 FROM pg_database WHERE datname = 'stalwart'");
    if (db.rowCount === 0) await client.query('CREATE DATABASE stalwart OWNER stalwart');
    await client.query('REVOKE ALL ON DATABASE stalwart FROM PUBLIC');
  } finally {
    await client.end();
  }
}

function run(command: string, args: string[], opts: { input?: string } = {}): string {
  const result = spawnSync(command, args, { encoding: 'utf8', input: opts.input });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.slice(0, 3).join(' ')}… : ${result.stderr || result.stdout}`,
    );
  }
  return result.stdout;
}

const compose = (...args: string[]) =>
  run('docker', ['compose', '-f', COMPOSE_FILE, '--profile', 'stalwart', ...args]);

async function waitForHealth(baseUrl: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${baseUrl}/healthz/live`)).ok) return;
    } catch {
      // pas encore à l'écoute
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${baseUrl} ne répond pas après ${String(timeoutMs / 1000)} s`);
}

/**
 * Applique le plan (D-66) : Stalwart arrêté, un conteneur jetable en mode récupération sert l'API
 * d'administration sur la boucle locale, `stalwart-cli apply` y pousse le plan, puis le conteneur
 * disparaît avec son mot de passe d'administration. Stalwart redémarre ensuite normalement.
 */
export async function applyPlanAndStart(plan = devStalwartPlan()): Promise<void> {
  writeFileSync(PLAN_FILE, plan);
  compose('stop', 'stalwart');
  const name = `newgate-dev-stalwart-apply-${String(process.pid)}`;
  const adminPassword = `dev-${randomUUID()}`;
  const recoveryUrl = `http://127.0.0.1:${String(DEV_STALWART.recoveryPort)}`;
  run('docker', [
    'run',
    '-d',
    '--rm',
    '--name',
    name,
    '--network',
    'host',
    '-e',
    'STALWART_RECOVERY_MODE=1',
    '-e',
    'STALWART_RECOVERY_MODE_BIND=127.0.0.1',
    '-e',
    `STALWART_RECOVERY_MODE_PORT=${String(DEV_STALWART.recoveryPort)}`,
    '-e',
    `STALWART_RECOVERY_ADMIN=admin:${adminPassword}`,
    '-e',
    `STALWART_DB_PASSWORD=${DEV_STALWART.dbPassword}`,
    '-v',
    `${CONFIG_FILE}:/etc/stalwart/config.json:ro`,
    '-v',
    `${PLAN_FILE}:/tmp/plan.ndjson:ro`,
    '-v',
    `${DEV_TLS_DIR}:${CONTAINER_TLS_DIR}:ro`,
    DEV_STALWART.image,
  ]);
  try {
    await waitForHealth(recoveryUrl, 60_000);
    run('docker', [
      'exec',
      name,
      'stalwart-cli',
      '--url',
      recoveryUrl,
      '--user',
      'admin',
      '--password',
      adminPassword,
      'apply',
      '--file',
      '/tmp/plan.ndjson',
    ]);
  } catch (error) {
    const logs = spawnSync('docker', ['logs', '--tail', '40', name], { encoding: 'utf8' });
    throw new Error(`${String(error)}\n${logs.stdout}${logs.stderr}`, { cause: error });
  } finally {
    spawnSync('docker', ['rm', '-f', name], { encoding: 'utf8' });
  }
  compose('up', '-d', '--wait', 'stalwart');
}
