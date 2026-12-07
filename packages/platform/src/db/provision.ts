import pg from 'pg';
import { moduleRole, moduleSchema } from './identifiers.ts';

const { escapeIdentifier, escapeLiteral } = pg;

/**
 * Durcit la base pour tous les rôles applicatifs (idempotent) :
 * - set_config interdit : le tenant ne peut être changé que par SET LOCAL, instruction non injectable dans une requête ;
 * - pas d'objets temporaires (masquage de noms, état persistant sur les connexions du pool) ;
 * - pas de CREATE dans public ; pas d'EXECUTE implicite sur les futures fonctions.
 * Nécessite un rôle d'administration propriétaire de la base (superutilisateur pour pg_catalog).
 */
export async function hardenDatabase(client: pg.ClientBase): Promise<void> {
  const { rows } = await client.query<{ db: string }>('select current_database() as db');
  const db = escapeIdentifier(rows[0]?.db ?? '');
  await client.query(
    'revoke execute on function pg_catalog.set_config(text, text, boolean) from public',
  );
  await client.query(
    'grant execute on function pg_catalog.set_config(text, text, boolean) to current_user',
  );
  await client.query(`revoke temporary on database ${db} from public`);
  await client.query('revoke create on schema public from public');
  await client.query('alter default privileges revoke execute on functions from public');
}

/**
 * Crée (ou remet en conformité) le schéma et le rôle de connexion d'un module.
 * Le rôle n'a que les droits DML sur son propre schéma : ni DDL, ni BYPASSRLS, ni accès aux autres schémas.
 * Idempotent. À exécuter avec le rôle d'administration, qui reste propriétaire du schéma.
 */
export async function provisionModule(
  admin: pg.Pool,
  opts: { module: string; password: string },
): Promise<void> {
  const role = escapeIdentifier(moduleRole(opts.module));
  const schema = escapeIdentifier(moduleSchema(opts.module));
  const client = await admin.connect();
  try {
    await client.query('begin');
    await hardenDatabase(client);
    const exists = await client.query('select 1 from pg_roles where rolname = $1', [
      moduleRole(opts.module),
    ]);
    if (exists.rowCount === 0) await client.query(`create role ${role}`);
    await client.query(
      `alter role ${role} with login nosuperuser nobypassrls nocreatedb nocreaterole noinherit password ${escapeLiteral(opts.password)}`,
    );
    await client.query(`create schema if not exists ${schema}`);
    await client.query(`revoke all on schema ${schema} from ${role}`);
    await client.query(`grant usage on schema ${schema} to ${role}`);
    await client.query(
      `grant select, insert, update, delete on all tables in schema ${schema} to ${role}`,
    );
    await client.query(`grant usage, select on all sequences in schema ${schema} to ${role}`);
    await client.query(
      `alter default privileges in schema ${schema} grant select, insert, update, delete on tables to ${role}`,
    );
    await client.query(
      `alter default privileges in schema ${schema} grant usage, select on sequences to ${role}`,
    );
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}
