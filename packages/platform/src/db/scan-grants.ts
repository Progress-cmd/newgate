import pg from 'pg';
import { moduleSchema, scanRole } from './identifiers.ts';

const { escapeIdentifier } = pg;

/**
 * Droits par colonne du rôle d'analyse `ngw_<module>` (D-89) : la liste blanche, et la seule. Le contrôle des
 * invariants refuse tout autre droit d'un `ngw_*` ; `applyScanGrants` n'accorde que ceux-ci. Les migrations de module
 * ne peuvent pas accorder de droit (contrôle statique) : c'est donc l'outil de migration qui les pose, après elles.
 */
export const SCAN_COLUMN_GRANTS: Readonly<
  Record<
    string,
    Readonly<
      Record<string, { readonly select: readonly string[]; readonly update: readonly string[] }>
    >
  >
> = {
  drive: {
    blobs: {
      select: [
        'tenant_id',
        'blob_id',
        'size_bytes',
        'sha256',
        'scan_status',
        'scan_seq',
        'scanned_seq',
      ],
      update: [
        'scan_status',
        'scan_reason',
        'scan_signature',
        'scanned_at',
        'scan_engine',
        'scanned_seq',
        'media_type',
        'media_pixels',
        'locked',
        'macros',
        'read_through',
        'released_at',
        'released_by',
      ],
    },
  },
};

/** Droits autorisés au rôle d'analyse, sous la forme `schéma.table.colonne:PRIVILÈGE` (pour le contrôle). */
export function allowedScanPrivileges(): string[] {
  return Object.entries(SCAN_COLUMN_GRANTS).flatMap(([schema, tables]) =>
    Object.entries(tables).flatMap(([table, { select, update }]) => [
      ...select.map((c) => `${schema}.${table}.${c}:SELECT`),
      ...update.map((c) => `${schema}.${table}.${c}:UPDATE`),
    ]),
  );
}

/**
 * Remet les droits du rôle d'analyse du module à la liste blanche : retire tout sur ses tables, puis accorde.
 * Sans effet si le rôle n'existe pas (instance antérieure à D-89) ou si le module n'a pas de table d'analyse.
 * Idempotent. À exécuter avec newgate_owner, dans la transaction de l'appelant, qui contrôle ensuite les
 * invariants.
 */
export async function applyScanGrants(client: pg.ClientBase, module: string): Promise<void> {
  const tables = SCAN_COLUMN_GRANTS[module];
  if (tables === undefined) return;
  const role = escapeIdentifier(scanRole(module));
  const schema = escapeIdentifier(moduleSchema(module));
  const exists = await client.query('select 1 from pg_roles where rolname = $1', [
    scanRole(module),
  ]);
  if (exists.rowCount === 0) return;
  for (const [table, { select, update }] of Object.entries(tables)) {
    const found = await client.query('select to_regclass($1) as t', [
      `${schema}.${escapeIdentifier(table)}`,
    ]);
    if ((found.rows[0] as { t: string | null }).t === null) continue;
    const target = `${schema}.${escapeIdentifier(table)}`;
    const cols = (names: readonly string[]): string =>
      names.map((c) => escapeIdentifier(c)).join(', ');
    await client.query(`revoke all on ${target} from ${role}`);
    // `revoke all on <table>` ne retire pas les droits par colonne : on les retire explicitement.
    const all = await client.query<{ attname: string }>(
      `select attname from pg_attribute where attrelid = $1::regclass and attnum > 0 and not attisdropped`,
      [target],
    );
    const every = cols(all.rows.map((r) => r.attname));
    await client.query(
      `revoke select (${every}), insert (${every}), update (${every}), references (${every}) on ${target} from ${role}`,
    );
    await client.query(`grant select (${cols(select)}) on ${target} to ${role}`);
    await client.query(`grant update (${cols(update)}) on ${target} to ${role}`);
  }
}
