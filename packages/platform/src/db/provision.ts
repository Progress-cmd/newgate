import pg from 'pg';
import { moduleRole, moduleSchema } from './identifiers.ts';

const { escapeIdentifier, escapeLiteral } = pg;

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
