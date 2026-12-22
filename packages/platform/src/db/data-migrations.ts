import type pg from 'pg';
import type { TenantId } from './tenant.ts';

/**
 * Création du schéma d'administration et de la table des migrations de données (D-93). Partagée avec
 * `migrateModule` : aucun rôle de module n'y a accès.
 */
export async function ensureAdminSchema(client: pg.Pool | pg.PoolClient): Promise<void> {
  await client.query('create schema if not exists newgate_admin');
  await client.query('revoke all on schema newgate_admin from public');
  await client.query(
    `create table if not exists newgate_admin.data_migrations (
       module text not null,
       name text not null,
       tenant_id uuid not null,
       done_at timestamptz not null default now(),
       primary key (module, name, tenant_id)
     )`,
  );
}

const LOCK = 'select pg_advisory_xact_lock(hashtext($1), hashtext($2))';

/**
 * Migration de données, tenant par tenant (D-93). `perTenant` doit être idempotente : un tenant n'est noté qu'après
 * son succès, donc une reprise après un arrêt recommence le tenant interrompu, et saute les tenants déjà faits.
 * Connexion `newgate_owner` (seul à écrire dans `newgate_admin`) ; `perTenant` ouvre sa propre connexion de module.
 */
export async function runDataMigration(
  owner: pg.Pool,
  opts: {
    module: string;
    name: string;
    tenants: readonly TenantId[];
    perTenant: (tenantId: TenantId) => Promise<void>;
  },
): Promise<{ done: number; skipped: number }> {
  // Une seule connexion : le pool de la commande d'administration n'en a qu'une, et le verrou est de session.
  const client = await owner.connect();
  let done = 0;
  let skipped = 0;
  try {
    // La création du schéma ne se fait pas deux fois en même temps.
    await client.query('begin');
    await client.query(LOCK, ['newgate:data-migration', '']);
    await ensureAdminSchema(client);
    await client.query('commit');
    // Deux lancements de la même migration s'attendent : le second trouve les tenants du premier notés.
    await client.query('select pg_advisory_lock(hashtext($1), hashtext($2))', [
      'newgate:data-migration',
      `${opts.module}:${opts.name}`,
    ]);
    try {
      for (const tenantId of opts.tenants) {
        const known = await client.query(
          'select 1 from newgate_admin.data_migrations where module = $1 and name = $2 and tenant_id = $3',
          [opts.module, opts.name, tenantId],
        );
        if (known.rowCount === 1) {
          skipped += 1;
          continue;
        }
        await opts.perTenant(tenantId);
        await client.query(
          `insert into newgate_admin.data_migrations (module, name, tenant_id) values ($1, $2, $3)
           on conflict do nothing`,
          [opts.module, opts.name, tenantId],
        );
        done += 1;
      }
    } finally {
      await client.query('select pg_advisory_unlock(hashtext($1), hashtext($2))', [
        'newgate:data-migration',
        `${opts.module}:${opts.name}`,
      ]);
    }
    return { done, skipped };
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
