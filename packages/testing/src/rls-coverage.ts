import type pg from 'pg';

interface TableRls {
  table: string;
  enabled: boolean;
  forced: boolean;
  tenant_policy: boolean;
}

/**
 * Vérifie que chaque table du schéma portant une colonne tenant_id a la RLS activée, forcée,
 * et une politique fondée sur app.tenant_id. Lève une erreur listant les tables non conformes.
 * À appeler dans les tests de migration de chaque module.
 */
export async function assertRlsCoverage(admin: pg.Pool, schema: string): Promise<void> {
  const { rows } = await admin.query<TableRls>(
    `select n.nspname || '.' || c.relname as table,
            c.relrowsecurity as enabled,
            c.relforcerowsecurity as forced,
            exists (
              select 1 from pg_policies p
              where p.schemaname = n.nspname and p.tablename = c.relname
                and (coalesce(p.qual, '') || coalesce(p.with_check, '')) like '%app.tenant_id%'
            ) as tenant_policy
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1
        and c.relkind in ('r', 'p')
        and exists (
          select 1 from pg_attribute a
          where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped
        )
      order by c.relname`,
    [schema],
  );
  const problems = rows.flatMap((r) => {
    const missing = [
      r.enabled ? null : 'RLS non activée',
      r.forced ? null : 'RLS non forcée',
      r.tenant_policy ? null : 'pas de politique app.tenant_id',
    ].filter((m): m is string => m !== null);
    return missing.length > 0 ? [`${r.table} : ${missing.join(', ')}`] : [];
  });
  if (problems.length > 0) {
    throw new Error(`Couverture RLS insuffisante :\n- ${problems.join('\n- ')}`);
  }
}
