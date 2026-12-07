const QUALIFIED_TABLE = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

/** Expression canonique : un tenant absent ou vide ('' sur une connexion réutilisée) ne voit rien. */
export const TENANT_PREDICATE =
  "tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid";

/**
 * SQL de la politique d'isolation par tenant, à placer dans la migration qui crée la table.
 * RLS activée ET forcée (s'applique aussi au propriétaire), en lecture comme en écriture.
 */
export function tenantIsolationSql(qualifiedTable: string): string {
  if (!QUALIFIED_TABLE.test(qualifiedTable)) {
    throw new Error('tenantIsolationSql : attendu "schema.table" en minuscules');
  }
  return [
    `alter table ${qualifiedTable} enable row level security;`,
    `alter table ${qualifiedTable} force row level security;`,
    `create policy tenant_isolation on ${qualifiedTable}`,
    `  using (${TENANT_PREDICATE})`,
    `  with check (${TENANT_PREDICATE});`,
  ].join('\n');
}
