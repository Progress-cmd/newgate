import type pg from 'pg';
import { allowedScanPrivileges } from './scan-grants.ts';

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
       -- Schéma d'administration (migrations, migrations de données) : propriétaire seul, aucun rôle de module n'y
       -- a de droit (contrôlé plus bas), donc pas de cloisonnement par tenant à y exiger.
       and n.nspname <> 'newgate_admin'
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
    -- Un rôle de module (ng_*, ngr_*, ngw_*) n'appartient à aucun rôle ; seul le propriétaire (ADMIN, par CREATEROLE) a ses rôles.
    select 'role-membership: ' || g.rolname || ' → ' || m.rolname
      from pg_auth_members am
      join pg_roles g on g.oid = am.roleid
      join pg_roles m on m.oid = am.member
     where m.rolname ~ '^ng[rw]?_' or (g.rolname ~ '^ng[rw]?_' and m.rolname <> current_user)
    union all
    -- Privilèges des rôles de module (ng_*, ngr_*, ngw_*) : exactement ceux que donne provisionModule, dans leur
    -- propre schéma (D-26, D-31, D-89). Un GRANT passé en SQL dynamique n'élargit donc ni un module, ni son relais,
    -- ni son rôle d'analyse (aucun droit sur les tables ; par colonne, seulement la liste blanche de scan-grants.ts).
    select 'privilege: ' || g.rolname || ' ' || a.privilege_type || ' ' || n.nspname || '.' || c.relname
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      cross join lateral aclexplode(c.relacl) a
      join pg_roles g on g.oid = a.grantee
     where g.rolname ~ '^ng[rw]?_' and ${USER_SCHEMAS}
       and not (g.rolname = 'ng_' || n.nspname and c.relname <> 'outbox'
                and a.privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'USAGE'))
       and not (g.rolname = 'ngr_' || n.nspname and c.relname = 'outbox'
                and a.privilege_type in ('SELECT', 'DELETE'))
    union all
    select 'privilege: ' || g.rolname || ' ' || a.privilege_type || ' '
           || n.nspname || '.' || c.relname || '.' || att.attname
      from pg_attribute att
      join pg_class c on c.oid = att.attrelid join pg_namespace n on n.oid = c.relnamespace
      cross join lateral aclexplode(att.attacl) a
      join pg_roles g on g.oid = a.grantee
     where g.rolname ~ '^ng[rw]?_' and ${USER_SCHEMAS} and not att.attisdropped
       and not (g.rolname = 'ng_' || n.nspname and c.relname <> 'outbox'
                and a.privilege_type in ('SELECT', 'INSERT', 'UPDATE'))
       and not (g.rolname = 'ng_' || n.nspname and c.relname = 'outbox'
                and att.attname in ('tenant_id', 'type', 'payload', 'available_at')
                and a.privilege_type = 'INSERT')
       and not (g.rolname = 'ngr_' || n.nspname and c.relname = 'outbox'
                and att.attname in ('claimed_until', 'attempts', 'available_at', 'failed_at', 'last_error')
                and a.privilege_type = 'UPDATE')
       -- Rôle d'analyse (D-89) : les seules colonnes de la liste blanche, dans son propre schéma.
       and not (g.rolname = 'ngw_' || n.nspname
                and n.nspname || '.' || c.relname || '.' || att.attname || ':' || a.privilege_type = any ($2::text[]))
    union all
    select 'privilege: ' || g.rolname || ' ' || a.privilege_type || ' schema ' || n.nspname
      from pg_namespace n
      cross join lateral aclexplode(n.nspacl) a
      join pg_roles g on g.oid = a.grantee
     where g.rolname ~ '^ng[rw]?_' and ${USER_SCHEMAS}
       and not (g.rolname in ('ng_' || n.nspname, 'ngr_' || n.nspname, 'ngw_' || n.nspname)
                and a.privilege_type = 'USAGE')
    union all
    select 'privilege: ' || g.rolname || ' ' || a.privilege_type || ' ' || n.nspname || '.' || p.proname
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      cross join lateral aclexplode(p.proacl) a
      join pg_roles g on g.oid = a.grantee
     where g.rolname ~ '^ng[rw]?_' and ${USER_SCHEMAS}
       and not (g.rolname = 'ng_' || n.nspname and a.privilege_type = 'EXECUTE')
    union all
    select 'privilege: ' || g.rolname || ' ' || a.privilege_type || ' database ' || d.datname
      from pg_database d
      cross join lateral aclexplode(d.datacl) a
      join pg_roles g on g.oid = a.grantee
     where d.datname = current_database() and g.rolname ~ '^ng[rw]?_'
    order by 1
    `,
    [CANONICAL_TENANT_QUAL, allowedScanPrivileges()],
  );
  return rows.map((r) => r.violation);
}
