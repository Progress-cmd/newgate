// admin bootstrap : base newgate, rôles newgate_owner et newgate_backup (bootstrapDatabase), puis une
// base et un rôle pour Keycloak et pour Stalwart (D-66). Seule commande qui utilise le superutilisateur
// Postgres ; idempotente.
import { bootstrapDatabase, scramVerifier } from '@newgate/platform';
import pg from 'pg';
import { AdminError } from './errors.ts';

const { escapeIdentifier, escapeLiteral } = pg;

/** Mot de passe porté par une URL Postgres (rôle de l'application). */
function passwordOf(url: string, variable: string): string {
  const password = decodeURIComponent(new URL(url).password);
  if (password === '') throw new AdminError(`${variable} : mot de passe absent de l'URL`);
  return password;
}

function databaseOf(url: string): string {
  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) {
    throw new AdminError('NEWGATE_PG_OWNER_URL : nom de base invalide');
  }
  return name;
}

function withDatabase(url: string, database: string): string {
  const next = new URL(url);
  next.pathname = `/${database}`;
  return next.toString();
}

async function exists(client: pg.Pool, sql: string, value: string): Promise<boolean> {
  return (await client.query(sql, [value])).rowCount !== 0;
}

/**
 * Rôle et base d'un service tiers (keycloak, stalwart) : propriétaire de sa seule base, fermée aux
 * autres. Vérificateur SCRAM calculé ici, instruction hors des journaux du serveur.
 */
async function ensureServiceDatabase(server: pg.Pool, name: string, password: string) {
  const verifier = escapeLiteral(scramVerifier(password));
  const client = await server.connect();
  try {
    await client.query('begin');
    await client.query("set local log_statement = 'none'");
    await client.query("set local log_min_error_statement = 'panic'");
    const known = (await client.query('select 1 from pg_roles where rolname = $1', [name]))
      .rowCount;
    await client.query(
      `${known === 0 ? 'create' : 'alter'} role ${escapeIdentifier(name)} login nosuperuser nocreatedb nocreaterole password ${verifier}`,
    );
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
  if (!(await exists(server, 'select 1 from pg_database where datname = $1', name))) {
    await server.query(`create database ${escapeIdentifier(name)} owner ${escapeIdentifier(name)}`);
  }
  await server.query(`revoke all on database ${escapeIdentifier(name)} from public`);
}

export async function bootstrapInstance(opts: {
  superuserUrl: string;
  ownerUrl: string;
  backupUrl: string;
  keycloakPassword: string;
  stalwartPassword: string;
}): Promise<void> {
  const database = databaseOf(opts.ownerUrl);
  const ownerPassword = passwordOf(opts.ownerUrl, 'NEWGATE_PG_OWNER_URL');
  const backupPassword = passwordOf(opts.backupUrl, 'NEWGATE_PG_BACKUP_URL');
  const server = new pg.Pool({ connectionString: opts.superuserUrl, max: 1 });
  try {
    if (!(await exists(server, 'select 1 from pg_database where datname = $1', database))) {
      await server.query(`create database ${escapeIdentifier(database)}`);
    }
    await ensureServiceDatabase(server, 'keycloak', opts.keycloakPassword);
    await ensureServiceDatabase(server, 'stalwart', opts.stalwartPassword);
  } finally {
    await server.end();
  }

  const target = new pg.Pool({
    connectionString: withDatabase(opts.superuserUrl, database),
    max: 1,
  });
  try {
    await bootstrapDatabase(target, { ownerPassword, backupPassword });
  } finally {
    await target.end();
  }
}
