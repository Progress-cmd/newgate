import pg from 'pg';
import { moduleRole, moduleSchema } from './identifiers.ts';
import { assertRolePassword, scramVerifier } from './scram.ts';

const { escapeIdentifier, escapeLiteral } = pg;

/** Le rôle d'un module a un attribut dangereux (superutilisateur, BYPASSRLS, CREATEROLE ou CREATEDB). */
export class UnsafeModuleRoleError extends Error {
  constructor(readonly role: string) {
    super(`Le rôle ${role} a des attributs interdits pour un module`);
    this.name = 'UnsafeModuleRoleError';
  }
}

/**
 * Crée (ou remet en conformité) le schéma et le rôle de connexion d'un module.
 * Le rôle n'a que les droits DML sur son propre schéma : ni DDL, ni BYPASSRLS, ni accès aux autres schémas.
 * Idempotent. À exécuter avec newgate_owner (voir bootstrapDatabase), qui reste propriétaire du schéma.
 * Le mot de passe n'est envoyé au serveur que sous forme de vérificateur SCRAM-SHA-256.
 */
export async function provisionModule(
  owner: pg.Pool,
  opts: { module: string; password: string },
): Promise<void> {
  const roleName = moduleRole(opts.module);
  const role = escapeIdentifier(roleName);
  const schema = escapeIdentifier(moduleSchema(opts.module));
  assertRolePassword(opts.password);
  const password = escapeLiteral(scramVerifier(opts.password));
  const client = await owner.connect();
  let broken = false;
  try {
    await client.query('begin');
    const exists = await client.query('select 1 from pg_roles where rolname = $1', [roleName]);
    // Un rôle CREATEROLE non superutilisateur ne peut pas toucher aux attributs SUPERUSER/BYPASSRLS :
    // les valeurs par défaut (faux) s'appliquent à la création, puis on vérifie.
    const verb = exists.rowCount === 0 ? 'create' : 'alter';
    await client.query(`${verb} role ${role} with login noinherit password ${password}`);
    const attrs = await client.query<{ unsafe: boolean }>(
      `select (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb) as unsafe
         from pg_roles where rolname = $1`,
      [roleName],
    );
    if (attrs.rows[0]?.unsafe !== false) throw new UnsafeModuleRoleError(roleName);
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
    // EXECUTE est retiré à PUBLIC (bootstrap) : on le rend au seul rôle du module, sur son schéma.
    // Sans risque d'élévation : SECURITY DEFINER est refusé par le contrôle des migrations.
    await client.query(`grant execute on all routines in schema ${schema} to ${role}`);
    await client.query(
      `alter default privileges in schema ${schema} grant execute on routines to ${role}`,
    );
    await client.query('commit');
  } catch (error) {
    await client.query('rollback').catch(() => {
      broken = true;
    });
    throw error;
  } finally {
    client.release(broken);
  }
}
