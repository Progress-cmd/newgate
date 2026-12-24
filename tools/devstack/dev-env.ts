// Valeurs de la pile de développement : mêmes défauts que infra/compose/dev.yml, surchargeables par l'environnement.
// Ce sont des secrets de développement, volontairement lisibles : ne jamais les réutiliser ailleurs.
import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const env = (name: string, fallback: string): string => process.env[name] ?? fallback;

export const ROOT = join(import.meta.dirname, '..', '..');
export const COMPOSE_FILE = join(ROOT, 'infra', 'compose', 'dev.yml');
export const LOCAL_DIR = join(ROOT, 'infra', 'compose', '.local');
export const CA_FILE = join(LOCAL_DIR, 'caddy-root.crt');
/** Certificat de Stalwart signé par la CA de Caddy (dev-tls.ts), refait par pnpm dev:infra, hors Git. */
export const DEV_TLS_DIR = join(LOCAL_DIR, 'stalwart-tls');
/** Clé privée des jetons dérivés pour Stalwart (D-69), créée par pnpm dev:infra, hors Git. */
export const STALWART_SIGNING_KEY_FILE = join(LOCAL_DIR, 'stalwart-issuer', 'signing-key.json');
/** Identifiant du tenant Acme, écrit par pnpm db:seed : ses membres créent des adresses (D-105). */
export const MAIL_OPEN_TO_FILE = join(LOCAL_DIR, 'mail-open-to');

export const dev = {
  httpsPort: env('NEWGATE_HTTPS_PORT', '443'),
  postgres: {
    host: '127.0.0.1',
    port: 54320,
    database: 'newgate',
    superuser: 'postgres',
    superuserPassword: env('NEWGATE_PG_SUPERUSER_PASSWORD', 'dev-postgres-password'),
    ownerPassword: env('NEWGATE_PG_OWNER_PASSWORD', 'dev-owner-password'),
    backupPassword: env('NEWGATE_PG_BACKUP_PASSWORD', 'dev-backup-password'),
  },
  valkey: {
    host: '127.0.0.1',
    port: 63790,
    password: env('NEWGATE_VALKEY_PASSWORD', 'dev-valkey-password'),
  },
  s3: {
    // Port publié par la pile (core et le worker tournent sur l'hôte).
    endpoint: 'http://127.0.0.1:18333',
    bucket: 'newgate-dev',
    accessKey: 'newgate-dev',
    secretKey: 'dev-s3-secret-key',
  },
} as const;

/** Mots de passe de développement des rôles d'un module (ng_, ngr_ et ngw_<module>). */
export function modulePasswords(module: string): {
  password: string;
  relayPassword: string;
  scanPassword: string;
} {
  return {
    password: `dev-ng-${module}-password`,
    relayPassword: `dev-ngr-${module}-password`,
    scanPassword: `dev-ngw-${module}-password`,
  };
}

/** Émetteur OIDC du realm de développement (valeur exacte du claim `iss`). */
export const REALM_ISSUER = publicUrl('auth', '/realms/newgate');

/** Vide avant le premier pnpm db:seed : création d'adresses fermée. */
const mailOpenTo = (): string =>
  existsSync(MAIL_OPEN_TO_FILE) ? readFileSync(MAIL_OPEN_TO_FILE, 'utf8').trim() : '';

/** Modules activés en dev, dans l'ordre des couches (même liste que modules.ts, sans importer les modules). */
const DEV_MODULES = [
  'tenancy',
  'identity',
  'authz',
  'drive',
  'mail',
  'calendar',
  'contacts',
  'email',
] as const;
/** Modules sans base (D-58, D-76) : pas d'URL de base à leur donner. */
const WITHOUT_DATABASE: readonly string[] = ['calendar', 'contacts', 'email'];

/**
 * Environnement de core et du worker sur la pile de dev : une URL ng_<module> et ngr_<module> par module,
 * l'émetteur Keycloak, et la CA de Caddy pour les appels HTTPS (NODE_EXTRA_CA_CERTS, lu au démarrage).
 */
export function devAppEnv(): Record<string, string> {
  const env: Record<string, string> = {
    NEWGATE_MODULES: DEV_MODULES.join(','),
    NEWGATE_OIDC_ISSUER: REALM_ISSUER,
    NODE_EXTRA_CA_CERTS: CA_FILE,
    NEWGATE_S3_ENDPOINT: dev.s3.endpoint,
    NEWGATE_S3_BUCKET: dev.s3.bucket,
    NEWGATE_S3_ACCESS_KEY_ID: dev.s3.accessKey,
    NEWGATE_S3_SECRET_ACCESS_KEY: dev.s3.secretKey,
    // clamd de la pile (infra/compose/dev.yml), port publié sur l'hôte : même valeur que DEV_CLAMAV.url (clamav.ts).
    NEWGATE_CLAMD_URL: 'tcp://127.0.0.1:13310',
    // Stalwart de la pile (tools/devstack/stalwart.ts) : JMAP en direct, émetteur statique (D-69).
    NEWGATE_STALWART_JMAP_URL: 'http://127.0.0.1:18090',
    NEWGATE_STALWART_ISSUER: 'http://127.0.0.1:18091',
    NEWGATE_STALWART_TOKEN_KEY_FILE: STALWART_SIGNING_KEY_FILE,
    NEWGATE_STALWART_ACCOUNT_DOMAIN: 'dav.newgate.localhost',
    NEWGATE_DAV_URL: publicUrl('dav', '/').replace(/\/$/, ''),
    NEWGATE_MAIL_DOMAINS: 'newgate.localhost',
    // Création d'adresses (D-105) : ouverte à Acme, fermée à Globex.
    NEWGATE_MAIL_OPEN_TO: mailOpenTo(),
    // Messages affichés depuis leur propre origine (D-77).
    NEWGATE_APP_URL: publicUrl('', ''),
    NEWGATE_CONTENT_URL: publicUrl('content', ''),
    // Éditeur Office (D-85), mêmes adresses que DEV_OFFICE (office.ts) ; démarré par pnpm dev:office.
    NEWGATE_OFFICE_PUBLIC_URL: publicUrl('office', ''),
    NEWGATE_OFFICE_INTERNAL_URL: 'http://127.0.0.1:9980',
    NEWGATE_OFFICE_WOPI_URL: 'http://127.0.0.1:3000',
  };
  for (const module of DEV_MODULES.filter((m) => !WITHOUT_DATABASE.includes(m))) {
    const { password, relayPassword, scanPassword } = modulePasswords(module);
    const key = module.toUpperCase();
    env[`NEWGATE_DATABASE_URL_${key}`] = postgresUrl(`ng_${module}`, password);
    env[`NEWGATE_RELAY_DATABASE_URL_${key}`] = postgresUrl(`ngr_${module}`, relayPassword);
    // Rôle d'analyse du worker (D-89), lu par le gestionnaire d'analyse (tâche 7).
    env[`NEWGATE_WORKER_DATABASE_URL_${key}`] = postgresUrl(`ngw_${module}`, scanPassword);
  }
  return env;
}

export function postgresUrl(user: string, password: string): string {
  const { host, port, database } = dev.postgres;
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${String(port)}/${database}`;
}

/** URL publique d'un hôte de la pile (`''` pour newgate.localhost, sinon le sous-domaine). */
export function publicUrl(sub: string, path = '/'): string {
  const host = sub === '' ? 'newgate.localhost' : `${sub}.newgate.localhost`;
  const port = dev.httpsPort === '443' ? '' : `:${dev.httpsPort}`;
  return `https://${host}${port}${path}`;
}

/** Le certificat racine de la CA interne de Caddy, exporté par export-ca.ts. */
export function caddyRootCa(): string {
  if (!existsSync(CA_FILE)) {
    throw new Error(`CA de Caddy absente (${CA_FILE}) : lancer pnpm dev:infra`);
  }
  return readFileSync(CA_FILE, 'utf8');
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

/**
 * Résolution DNS qui envoie `localhost` et `*.localhost` vers 127.0.0.1, même sur un poste dont le
 * résolveur ne le fait pas (RFC 6761). Les autres noms passent par le résolveur du système.
 */
export function localhostLookup(
  hostname: string,
  options: LookupOptions,
  callback: LookupCallback,
): void {
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    if (options.all === true) callback(null, [{ address: '127.0.0.1', family: 4 }]);
    else callback(null, '127.0.0.1', 4);
    return;
  }
  dnsLookup(hostname, options, callback as never);
}
