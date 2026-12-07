import type pg from 'pg';

/**
 * Forme normalisée (pg_get_expr, PostgreSQL 18) de TENANT_PREDICATE (rls.ts). Si une version de PostgreSQL la
 * présente autrement, le contrôle refuse toute migration : échec fermé, à ajuster ici.
 */
const CANONICAL_TENANT_QUAL =
  "(tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)";

const USER_SCHEMAS = `n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\\_%'`;

/**
 * Vérifie l'état réel de la base, quel que soit le SQL qui l'a produit (y compris dynamique) :
 * renvoie une entrée « règle: objet » par écart. À appeler dans la transaction de la migration.
 */
export async function databaseInvariantViolations(client: pg.ClientBase): Promise<string[]> {
  const { rows } = await client.query<{ violation: string }>(
    `
    select 'rls-not-forced: ' || n.nspname || '.' || c.relname as violation
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind in ('r', 'p') and ${USER_SCHEMAS}
       and exists (select 1 from pg_attribute a
                    where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped)
       and not (c.relrowsecurity and c.relforcerowsecurity)
    union all
    select 'permissive-policy: ' || n.nspname || '.' || c.relname || '.' || p.polname
      from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
     where p.polpermissive and p.polname <> 'tenant_isolation' and ${USER_SCHEMAS}
       -- Seule exception (D-31) : le relais de l'outbox du module, sur cette table et pour ce rôle seulement.
       and not (p.polname = 'outbox_relay' and c.relname = 'outbox' and p.polcmd = '*'
                and p.polroles = array[(select oid from pg_roles where rolname = 'ngr_' || n.nspname)]::oid[]
                and pg_get_expr(p.polqual, p.polrelid) = 'true'
                and pg_get_expr(p.polwithcheck, p.polrelid) = 'true')
    union all
    select 'tenant-policy-altered: ' || n.nspname || '.' || c.relname
      from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
     where p.polname = 'tenant_isolation' and ${USER_SCHEMAS}
       and not (p.polcmd = '*' and p.polroles = '{0}'
                and pg_get_expr(p.polqual, p.polrelid) is not distinct from $1
                and pg_get_expr(p.polwithcheck, p.polrelid) is not distinct from $1)
    union all
    select 'security-definer: ' || n.nspname || '.' || p.proname
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where p.prosecdef and ${USER_SCHEMAS}
    union all
    select 'view-without-security-invoker: ' || n.nspname || '.' || c.relname
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind = 'v' and ${USER_SCHEMAS}
       and not coalesce('security_invoker=true' = any (c.reloptions), false)
    union all
    select 'rule: ' || n.nspname || '.' || c.relname || '.' || r.rulename
      from pg_rewrite r join pg_class c on c.oid = r.ev_class join pg_namespace n on n.oid = c.relnamespace
     where r.rulename <> '_RETURN' and ${USER_SCHEMAS}
    union all
    -- Un rôle de module (ng_*, ngr_*) n'appartient à aucun rôle ; seul le propriétaire (ADMIN, par CREATEROLE) a ses rôles.
    select 'role-membership: ' || g.rolname || ' → ' || m.rolname
      from pg_auth_members am
      join pg_roles g on g.oid = am.roleid
      join pg_roles m on m.oid = am.member
     where m.rolname ~ '^ngr?_' or (g.rolname ~ '^ngr?_' and m.rolname <> current_user)
    order by 1
    `,
    [CANONICAL_TENANT_QUAL],
  );
  return rows.map((r) => r.violation);
}
