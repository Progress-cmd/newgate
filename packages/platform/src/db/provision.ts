import pg from 'pg';
import { moduleRole, moduleSchema, relayRole } from './identifiers.ts';
import { tenantIsolationSql } from './rls.ts';
import { assertRolePassword, scramVerifier } from './scram.ts';

const { escapeIdentifier, escapeLiteral } = pg;
const TENANT_SETTING = "NULLIF(current_setting('app.tenant_id', true), '')::uuid";

/** Le rôle d'un module a un attribut dangereux (superutilisateur, BYPASSRLS, CREATEROLE ou CREATEDB). */
export class UnsafeModuleRoleError extends Error {
  readonly role: string;

  constructor(role: string) {
    super(`Le rôle ${role} a des attributs interdits pour un module`);
    this.name = 'UnsafeModuleRoleError';
    this.role = role;
  }
}

/**
 * Crée (ou remet en conformité) le schéma, le rôle de connexion et l'outbox d'un module.
 * - `ng_<module>` : DML sur son propre schéma (ni DDL, ni BYPASSRLS, ni autre schéma) ; sur l'outbox,
 *   seulement `insert`.
 * - `ngr_<module>` (relais) : lit et acquitte l'outbox du module, tous tenants confondus, et rien d'autre (D-31).
 * Idempotent. À exécuter avec newgate_owner (voir bootstrapDatabase), qui reste propriétaire du schéma.
 * Les mots de passe ne sont envoyés au serveur que sous forme de vérificateur SCRAM-SHA-256.
 */
export async function provisionModule(
  owner: pg.Pool,
  opts: { module: string; password: string; relayPassword: string },
): Promise<void> {
  const roleName = moduleRole(opts.module);
  const relayName = relayRole(opts.module);
  const role = escapeIdentifier(roleName);
  const relay = escapeIdentifier(relayName);
  const schemaName = moduleSchema(opts.module);
  const schema = escapeIdentifier(schemaName);
  const outbox = `${schema}.outbox`;
  assertRolePassword(opts.password);
  assertRolePassword(opts.relayPassword);
  const client = await owner.connect();
  let broken = false;
  try {
    await client.query('begin');
    await upsertLoginRole(client, roleName, opts.password);
    await upsertLoginRole(client, relayName, opts.relayPassword);
    await client.query(`create schema if not exists ${schema}`);
    await createOutbox(client, schemaName, relayName);
    await client.query(`revoke all on schema ${schema} from ${role}, ${relay}`);
    await client.query(`grant usage on schema ${schema} to ${role}, ${relay}`);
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
    // Outbox : le module publie, le relais lit et acquitte.
    await client.query(`revoke all on ${outbox} from ${role}, ${relay}`);
    await client.query(`grant insert on ${outbox} to ${role}`);
    await client.query(
      `grant select, update (claimed_until, attempts), delete on ${outbox} to ${relay}`,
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

/** Crée ou met à jour un rôle de connexion de module, puis vérifie qu'il n'a aucun attribut dangereux. */
async function upsertLoginRole(
  client: pg.ClientBase,
  name: string,
  password: string,
): Promise<void> {
  const verifier = escapeLiteral(scramVerifier(password));
  const exists = await client.query('select 1 from pg_roles where rolname = $1', [name]);
  // Un rôle CREATEROLE non superutilisateur ne peut pas toucher aux attributs SUPERUSER/BYPASSRLS :
  // les valeurs par défaut (faux) s'appliquent à la création, puis on vérifie.
  const verb = exists.rowCount === 0 ? 'create' : 'alter';
  await client.query(
    `${verb} role ${escapeIdentifier(name)} with login noinherit password ${verifier}`,
  );
  const attrs = await client.query<{ unsafe: boolean }>(
    `select (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb) as unsafe
       from pg_roles where rolname = $1`,
    [name],
  );
  if (attrs.rows[0]?.unsafe !== false) throw new UnsafeModuleRoleError(name);
}

/** Table outbox du module (D-31) : isolée par tenant, plus la politique dédiée au relais. */
async function createOutbox(
  client: pg.ClientBase,
  schemaName: string,
  relayName: string,
): Promise<void> {
  const schema = escapeIdentifier(schemaName);
  const outbox = `${schema}.outbox`;
  await client.query(
    `create table if not exists ${outbox} (
       id uuid primary key default uuidv7(),
       tenant_id uuid not null default ${TENANT_SETTING},
       type text not null,
       payload jsonb not null,
       created_at timestamptz not null default now(),
       claimed_until timestamptz,
       attempts int not null default 0
     )`,
  );
  const policies = await client.query<{ polname: string }>(
    `select polname from pg_policy where polrelid = $1::regclass`,
    [`${schemaName}.outbox`],
  );
  const has = new Set(policies.rows.map((r) => r.polname));
  if (!has.has('tenant_isolation')) {
    await client.query(tenantIsolationSql(`${schemaName}.outbox`));
  } else {
    await client.query(`alter table ${outbox} enable row level security`);
    await client.query(`alter table ${outbox} force row level security`);
  }
  if (!has.has('outbox_relay')) {
    await client.query(
      `create policy outbox_relay on ${outbox} for all to ${escapeIdentifier(relayName)} using (true) with check (true)`,
    );
  }
}
