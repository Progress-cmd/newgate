// Requêtes des archives ZIP : éléments choisis, contenu des dossiers, tickets. Toujours dans une transaction
// withTenant.
import type { TenantDb, TenantId } from '@newgate/platform';
import { sql } from 'drizzle-orm';
import { MAX_DEPTH } from '../domain/tree.ts';
import { COLUMNS, many, type NodeRow } from './repository.ts';

/** Un seul paramètre, quel que soit le nombre d'identifiants (validés par l'appelant). */
const uuids = (ids: readonly string[]) => sql`${`{${ids.join(',')}}`}::uuid[]`;

export const nodesByIds = (tx: TenantDb, ids: readonly string[]): Promise<NodeRow[]> =>
  many(tx, sql`select ${COLUMNS} from drive.nodes where node_id = any(${uuids(ids)})`);

/**
 * Ces éléments et tout ce qu'ils contiennent, sans la corbeille : `limit` lignes au plus. Le parcours s'arrête là :
 * il ne coûte pas plus cher sur un arbre immense.
 *
 * Un niveau par requête (64 au plus) plutôt qu'une requête récursive : juste après un gros envoi, avant que Postgres
 * ait relu ses statistiques, `trashed_at is null` lui fait choisir l'index partiel des noms, qu'il croit vide, et il
 * compare chaque élément à tous les autres (4,5 s pour 10 000 dossiers, au lieu de 35 ms).
 */
export async function subtrees(
  tx: TenantDb,
  ids: readonly string[],
  limit: number,
): Promise<NodeRow[]> {
  const found: NodeRow[] = [];
  let level = await many(
    tx,
    sql`select ${COLUMNS} from drive.nodes
         where node_id = any(${uuids(ids)}) and trashed_at is null limit ${limit}`,
  );
  for (let depth = 1; level.length > 0 && depth <= MAX_DEPTH; depth += 1) {
    found.push(...level);
    const folders = level.filter((n) => n.kind !== 'file').map((n) => n.nodeId);
    const left = limit - found.length;
    if (folders.length === 0 || left <= 0) break;
    level = await many(
      tx,
      sql`select ${COLUMNS} from drive.nodes
           where parent_id = any(${uuids(folders)}) and trashed_at is null limit ${left}`,
    );
  }
  return found;
}

/** Contenu courant de chacun de ces éléments ; nul pour un dossier. */
export async function currentContents(
  tx: TenantDb,
  ids: readonly string[],
): Promise<{ nodeId: string; blobId: string | null }[]> {
  const result = await tx.execute<{ nodeId: string; blobId: string | null }>(sql`
    select node_id as "nodeId", blob_id as "blobId" from drive.nodes
     where node_id = any(${uuids(ids)})`);
  return result.rows;
}

/** Tickets expirés effacés à chaque émission : plus qu'il n'en naît. */
const PURGE_BATCH = 100;

export async function insertArchiveTicket(
  tx: TenantDb,
  tenantId: TenantId,
  t: { hash: Buffer; userId: string; nodeIds: readonly string[]; ttlSeconds: number },
): Promise<Date> {
  const result = await tx.execute<{ expiresAt: string | Date }>(sql`
    insert into drive.archive_tickets (tenant_id, ticket_hash, user_id, node_ids, expires_at)
    values (${tenantId}, ${t.hash}, ${t.userId}, ${uuids(t.nodeIds)},
            now() + make_interval(secs => ${t.ttlSeconds}))
    returning expires_at as "expiresAt"`);
  const at = result.rows[0]?.expiresAt;
  if (at === undefined) throw new Error("insertion du ticket d'archive sans résultat");
  await tx.execute(sql`
    delete from drive.archive_tickets
     where tenant_id = ${tenantId} and ticket_hash in (
       select ticket_hash from drive.archive_tickets
        where tenant_id = ${tenantId} and expires_at <= now()
        order by expires_at limit ${PURGE_BATCH}
          for update skip locked)`);
  return at instanceof Date ? at : new Date(at);
}

/** Compte une requête sur un ticket valide ; null s'il est inconnu, expiré ou épuisé. */
export async function useArchiveTicket(
  tx: TenantDb,
  hash: Buffer,
  maxUses: number,
): Promise<{ userId: string; nodeIds: string[] } | null> {
  const result = await tx.execute<{ userId: string; nodeIds: string[] }>(sql`
    update drive.archive_tickets set uses = uses + 1
     where ticket_hash = ${hash} and expires_at > now() and uses < ${maxUses}
    returning user_id as "userId", node_ids::text[] as "nodeIds"`);
  return result.rows[0] ?? null;
}
