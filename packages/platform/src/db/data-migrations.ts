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
       -- Pas de colonne tenant_id : table d'administration hors RLS (le contrôle d'isolation l'exigerait pour ce nom).
       tenant uuid not null,
       done_at timestamptz not null default now(),
       primary key (module, name, tenant)
     )`,
  );
}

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
  await ensureAdminSchema(owner);
  let done = 0;
  let skipped = 0;
  for (const tenantId of opts.tenants) {
    const known = await owner.query(
      'select 1 from newgate_admin.data_migrations where module = $1 and name = $2 and tenant = $3',
      [opts.module, opts.name, tenantId],
    );
    if (known.rowCount === 1) {
      skipped += 1;
      continue;
    }
    await opts.perTenant(tenantId);
    await owner.query(
      `insert into newgate_admin.data_migrations (module, name, tenant) values ($1, $2, $3)
       on conflict do nothing`,
      [opts.module, opts.name, tenantId],
    );
    done += 1;
  }
  return { done, skipped };
}
