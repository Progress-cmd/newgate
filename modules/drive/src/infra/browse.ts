// Requêtes SQL des vues du drive (D-102) : liste triée et filtrée, recherche, récents, favoris. Toujours appelées dans
// une transaction withTenant (RLS).
import type { TenantDb, TenantId } from '@newgate/platform';
import { type SQL, sql } from 'drizzle-orm';
import { extensionsOf, type FileType } from '../domain/file-type.ts';
import { MAX_DEPTH } from '../domain/tree.ts';
import { COLUMNS, many, type NodeRow } from './repository.ts';

export type SortKey = 'name' | 'modified' | 'size';
export interface Sort {
  key: SortKey;
  desc: boolean;
}

/** Dernière ligne lue : fichier ou dossier, valeur triée, puis nom et identifiant pour départager. */
export interface Position {
  file: boolean;
  /** Date ISO à la milliseconde (`modified`), octets (`size`) ; nul pour `name`, déjà dans `nameKey`. */
  value: string | number | null;
  nameKey: string;
  nodeId: string;
}

export const positionOf = (sort: Sort, last: NodeRow): Position => ({
  file: last.kind === 'file',
  value:
    sort.key === 'size'
      ? last.sizeBytes
      : sort.key === 'modified'
        ? last.updatedAt.toISOString()
        : null,
  nameKey: last.nameKey,
  nodeId: last.nodeId,
});

/** Dossiers d'abord dans les deux sens ; à valeur égale, par nom puis par identifiant. */
function keys(sort: Sort, at: Position | null): { expr: SQL; desc: boolean; value: SQL }[] {
  // À la milliseconde : la date sert de curseur et doit survivre à un aller-retour par Date.
  const primary = {
    name: { expr: sql`name_key`, value: sql`${at?.nameKey}` },
    modified: {
      expr: sql`date_trunc('milliseconds', updated_at)`,
      value: sql`${at?.value}::timestamptz`,
    },
    size: { expr: sql`size_bytes`, value: sql`${at?.value}::bigint` },
  }[sort.key];
  return [
    { expr: sql`(kind = 'file')`, desc: false, value: sql`${at?.file}::boolean` },
    { ...primary, desc: sort.desc },
    ...(sort.key === 'name'
      ? []
      : [{ expr: sql`name_key`, desc: false, value: sql`${at?.nameKey}` }]),
    { expr: sql`node_id`, desc: false, value: sql`${at?.nodeId}::uuid` },
  ];
}

/** Éléments vivants qui remplissent `where`, triés, après `at`. */
function sorted(
  tx: TenantDb,
  where: SQL,
  sort: Sort,
  at: Position | null,
  limit: number,
  type: FileType | undefined,
  from: SQL = sql`drive.nodes`,
): Promise<NodeRow[]> {
  const order = keys(sort, at);
  const after = order.reduceRight<SQL>(
    (rest, { expr, desc, value }) =>
      sql`(${expr} ${desc ? sql`<` : sql`>`} ${value} or (${expr} = ${value} and ${rest}))`,
    sql`false`,
  );
  return many(
    tx,
    sql`select ${COLUMNS} from ${from}
         where trashed_at is null and ${where}
           ${type === undefined ? sql`` : sql`and ${ofType(type)}`}
           ${at === null ? sql`` : sql`and ${after}`}
         order by ${sql.join(
           order.map(({ expr, desc }) => (desc ? sql`${expr} desc` : expr)),
           sql`, `,
         )}
         limit ${limit}`,
  );
}

const list = (values: readonly string[]): SQL =>
  sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  );

/** Même extension que `extensionOf` : après le dernier point, s'il n'est pas le premier caractère. */
function ofType(type: FileType): SQL {
  const { extensions, excluded } = extensionsOf(type);
  return sql`kind = 'file' and coalesce(substring(name_key from '.[.]([^.]*)$'), '')
    ${excluded ? sql`not in` : sql`in`} (${list(extensions)})`;
}

/**
 * Dossiers de l'arbre à la corbeille ou sous un dossier à la corbeille (elle ne marque que l'élément supprimé). On
 * descend depuis les dossiers supprimés, plutôt que de remonter depuis chaque élément.
 */
async function hiddenFolders(tx: TenantDb, rootId: string): Promise<string[]> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    with recursive hidden(id) as (
      select node_id from drive.nodes
       where root_id = ${rootId}::uuid and trashed_at is not null and kind = 'folder'
      union
      select n.node_id from hidden h join drive.nodes n on n.parent_id = h.id
       where n.kind = 'folder'
    )
    select id from hidden`);
  return rows.map((r) => r.id);
}

/**
 * Éléments de l'arbre qu'aucun dossier à la corbeille ne masque. Les dossiers masqués sont lus à part et passés en
 * tableau, que Postgres hache toujours : en sous-requête, il se fie à une estimation très fausse, et une recherche
 * dépassait 60 s avec 20 000 dossiers supprimés (mesuré).
 */
async function visibleIn(tx: TenantDb, rootId: string): Promise<SQL> {
  const hidden = await hiddenFolders(tx, rootId);
  return sql`root_id = ${rootId}::uuid and kind <> 'root'
    and parent_id <> all(${`{${hidden.join(',')}}`}::uuid[])`;
}

export interface PageOf {
  after: Position | null;
  limit: number;
  type?: FileType | undefined;
}

/** Enfants vivants d'un dossier. */
export const children = (
  tx: TenantDb,
  parentId: string,
  sort: Sort,
  page: PageOf,
): Promise<NodeRow[]> =>
  sorted(tx, sql`parent_id = ${parentId}::uuid`, sort, page.after, page.limit, page.type);

const BY_NAME: Sort = { key: 'name', desc: false };

/** Éléments dont le nom contient chaque mot (`searchWords`). `strpos` : aucun caractère n'est un joker. */
export const search = async (
  tx: TenantDb,
  rootId: string,
  words: readonly string[],
  page: PageOf,
): Promise<NodeRow[]> =>
  sorted(
    tx,
    sql`${await visibleIn(tx, rootId)} and ${sql.join(
      words.map((w) => sql`strpos(search_key, ${w}) > 0`),
      sql` and `,
    )}`,
    BY_NAME,
    page.after,
    page.limit,
    page.type,
  );

/**
 * Lus à partir des favoris, chacun par sa clé (`offset 0` l'impose) : sans statistiques, Postgres parcourt sinon tous
 * les favoris pour chaque élément de l'arbre (10 s mesurées sur 50 000 éléments).
 */
export const favorites = async (
  tx: TenantDb,
  rootId: string,
  userId: string,
  page: PageOf,
): Promise<NodeRow[]> =>
  sorted(
    tx,
    await visibleIn(tx, rootId),
    BY_NAME,
    page.after,
    page.limit,
    page.type,
    sql`(select n.* from drive.favorites f cross join lateral (
           select * from drive.nodes where node_id = f.node_id offset 0) n
          where f.user_id = ${userId}::uuid) nodes`,
  );

/**
 * Ceux de ces éléments qui ne sont pas à l'utilisateur, vivants comme tous leurs ancêtres, et dont aucun ancêtre n'est
 * lui-même dans la liste : ce qu'on lui a partagé, sans ce qu'un dossier partagé contient déjà.
 */
export const shared = async (
  tx: TenantDb,
  userId: string,
  nodeIds: readonly string[],
  page: PageOf,
): Promise<NodeRow[]> => {
  if (nodeIds.length === 0) return [];
  const ids = sql`${`{${nodeIds.join(',')}}`}::uuid[]`;
  const { rows } = await tx.execute<{ id: string }>(sql`
    with recursive up(id, above, lvl) as (
      select node_id, parent_id, 1 from drive.nodes where node_id = any(${ids})
      union all
      select up.id, n.parent_id, up.lvl + 1
        from up join drive.nodes n on n.node_id = up.above
       where up.lvl <= ${MAX_DEPTH}
    )
    select distinct up.id from up join drive.nodes n on n.node_id = up.above
     where n.trashed_at is not null or up.above = any(${ids})`);
  const hidden = new Set(rows.map((r) => r.id));
  const tops = nodeIds.filter((id) => !hidden.has(id));
  return sorted(
    tx,
    sql`node_id = any(${`{${tops.join(',')}}`}::uuid[]) and owner_id <> ${userId}::uuid
      and kind <> 'root'`,
    BY_NAME,
    page.after,
    page.limit,
    page.type,
  );
};

/** Derniers fichiers modifiés. */
export const recent = async (tx: TenantDb, rootId: string, limit: number): Promise<NodeRow[]> =>
  many(
    tx,
    sql`select ${COLUMNS} from drive.nodes
         where kind = 'file' and trashed_at is null and ${await visibleIn(tx, rootId)}
         order by updated_at desc, node_id desc
         limit ${limit}`,
  );

/** Durée maximale d'une requête d'une vue. */
const VIEW_TIMEOUT_MS = 5000;

/**
 * Règle les lectures d'une vue jusqu'à la fin de la transaction. Durée bornée : une vue lente ne garde pas une
 * connexion du pool, commun à tous les tenants. Compilation JIT coupée : sur un grand arbre, le coût estimé la
 * déclenche, et elle prend 270 ms pour 5 ms de travail (mesuré).
 */
export async function boundView(tx: TenantDb): Promise<void> {
  await tx.execute(sql.raw(`set local statement_timeout = ${String(VIEW_TIMEOUT_MS)}`));
  await tx.execute(sql`set local jit = off`);
}

export type PathStep = { nodeId: string; name: string };

/** Ancêtres de chaque élément, de la racine au parent, en une requête : chaque dossier n'est lu qu'une fois. */
export async function paths(
  tx: TenantDb,
  rows: readonly NodeRow[],
): Promise<Map<string, PathStep[]>> {
  const parents = [...new Set(rows.flatMap((r) => (r.parentId === null ? [] : [r.parentId])))];
  const known = new Map<string, PathStep & { parentId: string | null }>();
  if (parents.length > 0) {
    const result = await tx.execute<PathStep & { parentId: string | null }>(sql`
      with recursive up(id) as (
        select node_id from drive.nodes where node_id in (${list(parents)})
        union
        select n.parent_id from up join drive.nodes n on n.node_id = up.id
         where n.parent_id is not null
      )
      select node_id as "nodeId", parent_id as "parentId", name
        from drive.nodes where node_id in (select id from up)`);
    for (const row of result.rows) known.set(row.nodeId, row);
  }
  return new Map(
    rows.map((r) => {
      const path: PathStep[] = [];
      let step = r.parentId === null ? undefined : known.get(r.parentId);
      while (step !== undefined && path.length < MAX_DEPTH) {
        path.unshift({ nodeId: step.nodeId, name: step.name });
        step = step.parentId === null ? undefined : known.get(step.parentId);
      }
      return [r.nodeId, path];
    }),
  );
}

/** Ceux de ces nœuds que l'utilisateur a mis en favori. */
export async function favoritesAmong(
  tx: TenantDb,
  userId: string,
  nodeIds: readonly string[],
): Promise<Set<string>> {
  if (nodeIds.length === 0) return new Set();
  const result = await tx.execute<{ nodeId: string }>(sql`
    select node_id as "nodeId" from drive.favorites
     where user_id = ${userId}::uuid and node_id in (${list(nodeIds)})`);
  return new Set(result.rows.map((r) => r.nodeId));
}

/** Ajoute le favori, sauf si l'utilisateur en a déjà `max` ; faux dans ce cas. Répétable. */
export async function addFavorite(
  tx: TenantDb,
  tenantId: TenantId,
  userId: string,
  nodeId: string,
  max: number,
): Promise<boolean> {
  // Sérialise les ajouts d'un même utilisateur : sans verrou, deux ajouts simultanés passeraient le plafond.
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('drive.favorites'), hashtext(${userId}))`,
  );
  if ((await favoritesAmong(tx, userId, [nodeId])).size > 0) return true;
  const { rows } = await tx.execute<{ n: number }>(
    sql`select count(*)::int as n from drive.favorites where user_id = ${userId}::uuid`,
  );
  if ((rows[0]?.n ?? 0) >= max) return false;
  await tx.execute(sql`
    insert into drive.favorites (tenant_id, user_id, node_id)
    values (${tenantId}, ${userId}, ${nodeId})`);
  return true;
}

export async function removeFavorite(tx: TenantDb, userId: string, nodeId: string): Promise<void> {
  await tx.execute(sql`
    delete from drive.favorites where user_id = ${userId}::uuid and node_id = ${nodeId}::uuid`);
}
