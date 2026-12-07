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
  s3: { accessKey: 'newgate-dev', secretKey: 'dev-s3-secret-key' },
} as const;

/** Mots de passe de développement des rôles d'un module (ng_<module> et ngr_<module>). */
export function modulePasswords(module: string): { password: string; relayPassword: string } {
  return { password: `dev-ng-${module}-password`, relayPassword: `dev-ngr-${module}-password` };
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
