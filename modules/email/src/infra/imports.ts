// Tables email.imports et email.import_items (D-106). Toujours dans une transaction withTenant (RLS).
import type { TenantDb } from '@newgate/platform';
import { sql } from 'drizzle-orm';
import type { BatchItem, ImportOutcome, ImportState } from '../domain/import.ts';

export type ImportRow = {
  id: string;
  state: ImportState;
  createdAt: string;
  finishedAt: string | null;
  imported: number;
  existing: number;
  refused: number;
  kept: number;
};

const iso = (column: string) =>
  sql.raw(`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`);

/** Imports de l'utilisateur, le plus récent d'abord, avec leurs comptes. */
export async function listImports(
  tx: TenantDb,
  userId: string,
  opts: { id?: string; limit: number },
): Promise<ImportRow[]> {
  const { rows } = await tx.execute<ImportRow>(sql`
    with mine as (
      select tenant_id, id, state, created_at, finished_at from email.imports
      where user_id = ${userId} ${opts.id === undefined ? sql`` : sql`and id = ${opts.id}`}
      order by created_at desc, id desc limit ${opts.limit}
    )
    select m.id, m.state, ${iso('m.created_at')} as "createdAt", ${iso('m.finished_at')} as "finishedAt",
      (count(*) filter (where i.state in ('imported', 'kept')))::int as imported,
      (count(*) filter (where i.state = 'existing'))::int as existing,
      (count(*) filter (where i.state = 'refused'))::int as refused,
      (count(*) filter (where i.state = 'kept'))::int as kept
    from mine m left join email.import_items i on i.tenant_id = m.tenant_id and i.import_id = m.id
    group by m.id, m.state, m.created_at, m.finished_at
    order by m.created_at desc, m.id desc`);
  return rows;
}

/** Ouvre un import ; faux si un autre est déjà ouvert. */
export async function openImport(
  tx: TenantDb,
  row: { tenantId: string; userId: string; id: string },
): Promise<boolean> {
  const { rows } = await tx.execute(sql`
    insert into email.imports (tenant_id, id, user_id)
    values (${row.tenantId}, ${row.id}, ${row.userId})
    on conflict (tenant_id, user_id) where state in ('running', 'cancelling') do nothing
    returning id`);
  return rows.length > 0;
}

/** Change l'état d'un import ; faux s'il n'est plus dans l'un des états attendus, ou si un autre est ouvert. */
export async function moveImport(
  tx: TenantDb,
  userId: string,
  id: string,
  from: readonly ImportState[],
  to: ImportState,
): Promise<boolean> {
  const { rows } = await tx.execute(sql`
    update email.imports set state = ${to},
      finished_at = case when ${to} in ('done', 'cancelled') then now() else finished_at end
    where user_id = ${userId} and id = ${id}
      and state in (${sql.join(
        from.map((state) => sql`${state}`),
        sql`, `,
      )})
      and not exists (
        select 1 from email.imports o
        where o.user_id = ${userId} and o.id <> ${id} and o.state in ('running', 'cancelling'))
    returning id`);
  return rows.length > 0;
}

/** Octets que cette personne a importés et gardés. */
export async function importedBytes(tx: TenantDb, userId: string): Promise<number> {
  const { rows } = await tx.execute<{ bytes: string }>(sql`
    select coalesce(sum(i.size), 0)::text as bytes
    from email.import_items i
    join email.imports m on m.tenant_id = i.tenant_id and m.id = i.import_id
    where m.user_id = ${userId} and i.state in ('pending', 'imported', 'kept')`);
  return Number(rows[0]?.bytes ?? 0);
}

const list = (values: readonly string[]) =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );
const hashes = (fingerprints: readonly string[]) =>
  sql.join(
    fingerprints.map((hex) => sql`decode(${hex}, 'hex')`),
    sql`, `,
  );
const HEX = sql`encode(i.fingerprint, 'hex')`;

/** Messages de cet import dont le sort est connu. */
export async function settledItems(
  tx: TenantDb,
  importId: string,
  fingerprints: readonly string[],
): Promise<Map<string, ImportOutcome>> {
  if (fingerprints.length === 0) return new Map();
  const { rows } = await tx.execute<{ fingerprint: string; state: ImportOutcome }>(sql`
    select ${HEX} as fingerprint, i.state from email.import_items i
    where i.import_id = ${importId} and i.state in ('imported', 'existing', 'refused')
      and i.fingerprint in (${hashes(fingerprints)})`);
  return new Map(rows.map((row) => [row.fingerprint, row.state]));
}

/** Messages déjà créés par un autre import de la même personne. */
export async function importedBefore(
  tx: TenantDb,
  userId: string,
  importId: string,
  fingerprints: readonly string[],
): Promise<{ fingerprint: string; emailId: string }[]> {
  if (fingerprints.length === 0) return [];
  const { rows } = await tx.execute<{ fingerprint: string; emailId: string }>(sql`
    select ${HEX} as fingerprint, i.email_id as "emailId" from email.import_items i
    join email.imports m on m.tenant_id = i.tenant_id and m.id = i.import_id
    where m.user_id = ${userId} and i.import_id <> ${importId} and i.state in ('imported', 'kept')
      and i.fingerprint in (${hashes(fingerprints)})`);
  return rows;
}

export type NewItem = Pick<BatchItem, 'size' | 'receivedAt' | 'mailboxIds'> & {
  fingerprint: string;
};

/** Note des messages avant de les demander à Stalwart, ou parce qu'ils ne le seront pas. */
export async function addItems(
  tx: TenantDb,
  owner: { tenantId: string; importId: string },
  items: readonly NewItem[],
  state: 'pending' | 'existing',
): Promise<void> {
  if (items.length === 0) return;
  await tx.execute(sql`
    insert into email.import_items
      (tenant_id, import_id, fingerprint, state, mailbox_ids, received_at, size)
    values ${sql.join(
      items.map(
        (item) => sql`(${owner.tenantId}, ${owner.importId}, decode(${item.fingerprint}, 'hex'),
          ${state}, array[${list(item.mailboxIds)}]::text[], ${item.receivedAt}, ${item.size})`,
      ),
      sql`, `,
    )}
    on conflict (tenant_id, import_id, fingerprint)
      do update set state = excluded.state, mailbox_ids = excluded.mailbox_ids, tried_at = now()
      where import_items.state = 'pending'`);
}

export async function markImported(
  tx: TenantDb,
  importId: string,
  created: readonly { fingerprint: string; emailId: string }[],
): Promise<void> {
  if (created.length === 0) return;
  await tx.execute(sql`
    update email.import_items i set state = 'imported', email_id = c.email_id
    from (values ${sql.join(
      created.map((c) => sql`(decode(${c.fingerprint}, 'hex'), ${c.emailId}::text)`),
      sql`, `,
    )}) as c (fingerprint, email_id)
    where i.import_id = ${importId} and i.fingerprint = c.fingerprint and i.state = 'pending'`);
}

/** Messages refusés par Stalwart : gardés pour le bilan. */
export async function markRefused(
  tx: TenantDb,
  importId: string,
  fingerprints: readonly string[],
): Promise<void> {
  if (fingerprints.length === 0) return;
  await tx.execute(sql`
    update email.import_items i set state = 'refused'
    where i.import_id = ${importId} and i.state = 'pending'
      and i.fingerprint in (${hashes(fingerprints)})`);
}

export type PendingItem = { fingerprint: string; receivedAt: string; settling: boolean };

/** Messages dont on ne sait pas s'ils ont été créés ; `settling` : demandés il y a trop peu de temps. */
export async function pendingItems(
  tx: TenantDb,
  importId: string,
  settleMs: number,
): Promise<PendingItem[]> {
  const { rows } = await tx.execute<PendingItem>(sql`
    select ${HEX} as fingerprint, ${iso('i.received_at')} as "receivedAt",
      i.tried_at > now() - make_interval(secs => ${settleMs / 1000}) as settling
    from email.import_items i where i.import_id = ${importId} and i.state = 'pending'
    order by i.received_at limit 500`);
  return rows;
}

export async function dropItems(
  tx: TenantDb,
  importId: string,
  fingerprints: readonly string[],
): Promise<void> {
  if (fingerprints.length === 0) return;
  await tx.execute(sql`
    delete from email.import_items i
    where i.import_id = ${importId} and i.fingerprint in (${hashes(fingerprints)})`);
}

export type AddedItem = { fingerprint: string; emailId: string; mailboxIds: string[] };

/** Messages créés par cet import, pas encore repris par l'annulation. */
export async function addedItems(
  tx: TenantDb,
  importId: string,
  limit: number,
): Promise<AddedItem[]> {
  const { rows } = await tx.execute<AddedItem>(sql`
    select ${HEX} as fingerprint, i.email_id as "emailId", i.mailbox_ids as "mailboxIds"
    from email.import_items i where i.import_id = ${importId} and i.state = 'imported'
    order by i.fingerprint limit ${limit}`);
  return rows;
}

export async function markKept(
  tx: TenantDb,
  importId: string,
  fingerprints: readonly string[],
): Promise<void> {
  if (fingerprints.length === 0) return;
  await tx.execute(sql`
    update email.import_items i set state = 'kept'
    where i.import_id = ${importId} and i.state = 'imported'
      and i.fingerprint in (${hashes(fingerprints)})`);
}
