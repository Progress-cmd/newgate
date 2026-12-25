// Requêtes SQL de l'arborescence (schéma drive). Toujours appelées dans une transaction withTenant :
// la RLS limite chaque requête au tenant courant.
import type { TenantDb, TenantId } from '@newgate/platform';
import { type SQL, sql } from 'drizzle-orm';
import { MAX_DEPTH } from '../domain/tree.ts';
import { releaseBlobs } from './versions.ts';

export type NodeKind = 'root' | 'folder' | 'file';

export interface NodeRow {
  nodeId: string;
  kind: NodeKind;
  ownerId: string;
  rootId: string;
  parentId: string | null;
  name: string;
  nameKey: string;
  sizeBytes: number;
  createdAt: Date;
  updatedAt: Date;
  trashedAt: Date | null;
  /** Qui l'a mis à la corbeille ; nul avant le partage (1.8), et hors de la corbeille. */
  trashedBy: string | null;
}

type RawNode = {
  nodeId: string;
  kind: NodeKind;
  ownerId: string;
  rootId: string;
  parentId: string | null;
  name: string;
  nameKey: string;
  sizeBytes: string | number;
  createdAt: string | Date;
  updatedAt: string | Date;
  trashedAt: string | Date | null;
  trashedBy: string | null;
};

export const COLUMNS =
  sql.raw(`node_id as "nodeId", kind, owner_id as "ownerId", root_id as "rootId",
  parent_id as "parentId", name, name_key as "nameKey", size_bytes as "sizeBytes",
  created_at as "createdAt", updated_at as "updatedAt", trashed_at as "trashedAt", trashed_by as "trashedBy"`);

const toDate = (v: string | Date): Date => (v instanceof Date ? v : new Date(v));

const toRow = (r: RawNode): NodeRow => ({
  ...r,
  sizeBytes: Number(r.sizeBytes),
  createdAt: toDate(r.createdAt),
  updatedAt: toDate(r.updatedAt),
  trashedAt: r.trashedAt === null ? null : toDate(r.trashedAt),
});

export async function many(tx: TenantDb, query: SQL): Promise<NodeRow[]> {
  const result = await tx.execute<RawNode>(query);
  return result.rows.map(toRow);
}

async function one(tx: TenantDb, query: SQL): Promise<NodeRow | null> {
  return (await many(tx, query))[0] ?? null;
}

/**
 * Le nœud puis ses ancêtres par `parent_id`, jusqu'à la racine. Au plus MAX_DEPTH + 1 lignes : une
 * chaîne plus longue est corrompue et doit être refusée par l'appelant.
 */
export function chain(tx: TenantDb, nodeId: string): Promise<NodeRow[]> {
  return many(
    tx,
    sql`with recursive c(id, up, lvl) as (
          select node_id, parent_id, 1 from drive.nodes where node_id = ${nodeId}::uuid
          union all
          select n.node_id, n.parent_id, c.lvl + 1
            from c join drive.nodes n on n.node_id = c.up
           where c.lvl <= ${MAX_DEPTH}
        )
        select ${COLUMNS} from c join drive.nodes on node_id = c.id order by c.lvl`,
  );
}

/** Hauteur du sous-arbre (1 pour un élément sans enfant), corbeille comprise. */
export async function subtreeHeight(tx: TenantDb, nodeId: string): Promise<number> {
  const result = await tx.execute<{ height: number }>(
    sql`with recursive s(id, lvl) as (
          select ${nodeId}::uuid, 1
          union all
          select n.node_id, s.lvl + 1
            from s join drive.nodes n on n.parent_id = s.id
           where s.lvl <= ${MAX_DEPTH}
        )
        select max(lvl)::int as height from s`,
  );
  return result.rows[0]?.height ?? 1;
}

export function rootOfOwner(tx: TenantDb, ownerId: string): Promise<NodeRow | null> {
  return one(
    tx,
    sql`select ${COLUMNS} from drive.nodes where owner_id = ${ownerId}::uuid and kind = 'root'`,
  );
}

export async function insertRoot(
  tx: TenantDb,
  tenantId: TenantId,
  nodeId: string,
  ownerId: string,
): Promise<void> {
  await tx.execute(sql`
    insert into drive.nodes (tenant_id, node_id, kind, owner_id, root_id, name, name_key)
    values (${tenantId}, ${nodeId}, 'root', ${ownerId}, ${nodeId}, '', '')
    on conflict (tenant_id, owner_id) where kind = 'root' do nothing`);
}

/** Racines des nœuds donnés (les identifiants inconnus sont ignorés). */
export async function rootIdsOf(tx: TenantDb, nodeIds: readonly string[]): Promise<string[]> {
  if (nodeIds.length === 0) return [];
  const list = sql.join(
    nodeIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const result = await tx.execute<{ rootId: string }>(
    sql`select distinct root_id as "rootId" from drive.nodes where node_id in (${list})`,
  );
  return result.rows.map((r) => r.rootId);
}

/** Sérialise les mutations de ces arbres (D-44), dans l'ordre des identifiants. */
export async function lockRoots(tx: TenantDb, rootIds: readonly string[]): Promise<void> {
  for (const id of [...new Set(rootIds)].sort()) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('drive.tree'), hashtext(${id}))`);
  }
}

export function liveChild(
  tx: TenantDb,
  parentId: string,
  nameKey: string,
): Promise<NodeRow | null> {
  return one(
    tx,
    sql`select ${COLUMNS} from drive.nodes
         where parent_id = ${parentId}::uuid and name_key = ${nameKey} and trashed_at is null`,
  );
}

export async function insertFolder(
  tx: TenantDb,
  tenantId: TenantId,
  row: { nodeId: string; parent: NodeRow; name: string; nameKey: string },
): Promise<NodeRow> {
  const inserted = await one(
    tx,
    sql`insert into drive.nodes
          (tenant_id, node_id, kind, owner_id, root_id, parent_id, name, name_key)
        values (${tenantId}, ${row.nodeId}, 'folder', ${row.parent.ownerId}, ${row.parent.rootId},
                ${row.parent.nodeId}, ${row.name}, ${row.nameKey})
        returning ${COLUMNS}`,
  );
  if (inserted === null) throw new Error('insertion du dossier sans résultat');
  return inserted;
}

/**
 * Place le nœud (nom, parent, sortie de corbeille) et propage la racine à son sous-arbre. `updated_at` ne change pas :
 * c'est la date du contenu, celle du tri et des récents (D-102).
 */
export async function placeNode(
  tx: TenantDb,
  nodeId: string,
  to: { parent: NodeRow; name: string; nameKey: string },
): Promise<NodeRow> {
  const updated = await one(
    tx,
    sql`update drive.nodes
           set parent_id = ${to.parent.nodeId}, name = ${to.name}, name_key = ${to.nameKey},
               trashed_at = null, trashed_by = null
         where node_id = ${nodeId}::uuid
        returning ${COLUMNS}`,
  );
  if (updated === null) throw new Error('mise à jour du nœud sans résultat');
  if (updated.rootId !== to.parent.rootId) {
    await tx.execute(sql`
      with recursive s(id) as (
        select ${nodeId}::uuid
        union all
        select n.node_id from s join drive.nodes n on n.parent_id = s.id
      )
      update drive.nodes set root_id = ${to.parent.rootId}
       where node_id in (select id from s)`);
    return { ...updated, rootId: to.parent.rootId };
  }
  return updated;
}

export async function markTrashed(tx: TenantDb, nodeId: string, by: string): Promise<void> {
  // À la milliseconde : la date sert de curseur et doit survivre à un aller-retour par Date.
  await tx.execute(sql`
    update drive.nodes
       set trashed_at = date_trunc('milliseconds', now()), trashed_by = ${by}::uuid
     where node_id = ${nodeId}::uuid`);
}

/** Éléments mis à la corbeille dans l'arbre, du plus récent au plus ancien. */
export function trashed(
  tx: TenantDb,
  rootId: string,
  after: readonly [string, string] | null,
  limit: number,
): Promise<NodeRow[]> {
  const from =
    after === null
      ? sql``
      : sql`and (trashed_at, node_id) < (${after[0]}::timestamptz, ${after[1]}::uuid)`;
  return many(
    tx,
    sql`select ${COLUMNS} from drive.nodes
         where root_id = ${rootId}::uuid and trashed_at is not null ${from}
         order by trashed_at desc, node_id desc
         limit ${limit}`,
  );
}

export async function insertFile(
  tx: TenantDb,
  tenantId: TenantId,
  row: {
    nodeId: string;
    parent: NodeRow;
    name: string;
    nameKey: string;
    blobId: string;
    sizeBytes: number;
    authorId: string;
  },
): Promise<NodeRow> {
  const inserted = await one(
    tx,
    sql`insert into drive.nodes
          (tenant_id, node_id, kind, owner_id, root_id, parent_id, name, name_key, blob_id, size_bytes,
           content_author_id)
        values (${tenantId}, ${row.nodeId}, 'file', ${row.parent.ownerId}, ${row.parent.rootId},
                ${row.parent.nodeId}, ${row.name}, ${row.nameKey}, ${row.blobId}, ${row.sizeBytes},
                ${row.authorId})
        returning ${COLUMNS}`,
  );
  if (inserted === null) throw new Error('insertion du fichier sans résultat');
  return inserted;
}

/** Nouveaux nœuds d'un même arbre, en une instruction : un dossier peut y précéder ou suivre son contenu. */
export async function insertNodes(
  tx: TenantDb,
  tenantId: TenantId,
  within: Pick<NodeRow, 'ownerId' | 'rootId'>,
  authorId: string,
  nodes: readonly {
    nodeId: string;
    parentId: string;
    name: string;
    nameKey: string;
    /** Nul : un dossier. */
    blobId: string | null;
    sizeBytes: number;
  }[],
): Promise<void> {
  await tx.execute(sql`
    insert into drive.nodes
      (tenant_id, node_id, kind, owner_id, root_id, parent_id, name, name_key, blob_id, size_bytes,
       content_author_id)
    select ${tenantId}, r."nodeId", case when r."blobId" is null then 'folder' else 'file' end,
           ${within.ownerId}, ${within.rootId}, r."parentId", r.name, r."nameKey", r."blobId",
           r."sizeBytes", case when r."blobId" is not null then ${authorId}::uuid end
      from jsonb_to_recordset(${JSON.stringify(nodes)}::jsonb)
           as r("nodeId" uuid, "parentId" uuid, name text, "nameKey" text, "blobId" uuid,
                "sizeBytes" bigint)`);
}

/**
 * Supprime les éléments à la corbeille de l'arbre et tous leurs descendants, leurs versions et
 * contenus, et les sessions qui les visaient. Rend ce qu'il faut pour le quota et l'effacement S3.
 */
export async function purgeTrash(
  tx: TenantDb,
  rootId: string,
): Promise<{
  nodeIds: string[];
  usedBytes: number;
  blobIds: string[];
  sessions: { reservedBytes: number; blobIds: string[] };
}> {
  const doomed = sql`
    with recursive s(id) as (
      select node_id from drive.nodes where root_id = ${rootId}::uuid and trashed_at is not null
      union
      select n.node_id from s join drive.nodes n on n.parent_id = s.id
    )
    select id from s`;
  const sessions = await tx.execute<{ sizeBytes: string; blobId: string; status: string }>(sql`
    delete from drive.uploads where parent_id in (${doomed})
    returning size_bytes::text as "sizeBytes", blob_id as "blobId", status`);
  // Avant les nœuds : leur suppression emporte les versions en cascade, et leurs contenus avec.
  const versions = await tx.execute<{ blobId: string }>(sql`
    delete from drive.versions where node_id in (${doomed}) returning blob_id as "blobId"`);
  const nodes = await tx.execute<{ nodeId: string; blobId: string | null }>(sql`
    delete from drive.nodes where node_id in (${doomed})
    returning node_id as "nodeId", blob_id as "blobId"`);
  const { blobIds, bytes: usedBytes } = await releaseBlobs(tx, [
    ...nodes.rows.flatMap((r) => (r.blobId === null ? [] : [r.blobId])),
    ...versions.rows.map((r) => r.blobId),
  ]);
  return {
    nodeIds: nodes.rows.map((r) => r.nodeId),
    usedBytes,
    blobIds,
    sessions: {
      reservedBytes: sessions.rows.reduce((sum, r) => sum + Number(r.sizeBytes), 0),
      blobIds: sessions.rows.filter((r) => r.status === 'receiving').map((r) => r.blobId),
    },
  };
}
