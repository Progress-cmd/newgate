import pg from 'pg';
import { assertRolePassword, scramVerifier } from './scram.ts';

const { escapeIdentifier, escapeLiteral } = pg;

export const OWNER_ROLE = 'newgate_owner';
export const BACKUP_ROLE = 'newgate_backup';
export const ADMIN_SCHEMA = 'newgate_admin';

/**
 * Prépare une base vierge (idempotent). Seule étape qui exige un superutilisateur :
 * - newgate_owner : propriétaire de la base, provisionne et migre les modules ; ni SUPERUSER ni BYPASSRLS,
 *   donc soumis à la RLS forcée comme tout le monde ;
 * - newgate_backup : lecture seule de toutes les données (BYPASSRLS + pg_read_all_data), pour pg_dump ;
 * - durcissement : set_config retiré à PUBLIC (le tenant ne change que par SET LOCAL), pas d'objets
 *   temporaires, pas de CREATE dans public, pas d'EXECUTE implicite sur les futures fonctions.
 * Les mots de passe ne transitent que sous forme de vérificateur SCRAM-SHA-256.
 */
export async function bootstrapDatabase(
  superuser: pg.Pool,
  opts: { ownerPassword: string; backupPassword: string },
): Promise<void> {
  assertRolePassword(opts.ownerPassword);
  assertRolePassword(opts.backupPassword);
  const owner = escapeIdentifier(OWNER_ROLE);
  const backup = escapeIdentifier(BACKUP_ROLE);
  const schema = escapeIdentifier(ADMIN_SCHEMA);
  const client = await superuser.connect();
  let broken = false;
  try {
    await client.query('begin');
    const { rows } = await client.query<{ db: string }>('select current_database() as db');
    const db = escapeIdentifier(rows[0]?.db ?? '');

    await upsertRole(
      client,
      OWNER_ROLE,
      `login nosuperuser nobypassrls createrole nocreatedb noreplication noinherit password ${escapeLiteral(scramVerifier(opts.ownerPassword))}`,
    );
    await upsertRole(
      client,
      BACKUP_ROLE,
      `login nosuperuser bypassrls nocreaterole nocreatedb noreplication inherit password ${escapeLiteral(scramVerifier(opts.backupPassword))}`,
    );
    await client.query(`grant pg_read_all_data to ${backup}`);

    await client.query(`alter database ${db} owner to ${owner}`);
    await client.query(`create schema if not exists ${schema} authorization ${owner}`);
    await client.query(`alter schema ${schema} owner to ${owner}`);
    await client.query(`revoke all on schema ${schema} from public`);

    await client.query(
      'revoke execute on function pg_catalog.set_config(text, text, boolean) from public',
    );
    await client.query(
      `grant execute on function pg_catalog.set_config(text, text, boolean) to ${owner}, ${backup}`,
    );
    await client.query(`revoke temporary on database ${db} from public`);
    await client.query('revoke create on schema public from public');
    await client.query(
      `alter default privileges for role ${owner} revoke execute on functions from public`,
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

async function upsertRole(client: pg.ClientBase, name: string, attributes: string): Promise<void> {
  const exists = await client.query('select 1 from pg_roles where rolname = $1', [name]);
  const verb = exists.rowCount === 0 ? 'create' : 'alter';
  await client.query(`${verb} role ${escapeIdentifier(name)} with ${attributes}`);
}
