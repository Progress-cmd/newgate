// Requêtes des jetons d'édition et des verrous WOPI (D-86, D-87). Toujours dans une transaction
// withTenant. L'expiration se lit avec clock_timestamp() : now() est figé au début de la transaction,
// donc avant l'attente du verrou de l'arbre.
import type { TenantDb, TenantId } from '@newgate/platform';
import { sql } from 'drizzle-orm';
import { MAX_DEPTH } from '../domain/tree.ts';

export interface EditToken {
  userId: string;
  nodeId: string;
  canWrite: boolean;
  archived: boolean;
  writtenBlobId: string | null;
}

const TOKEN = sql.raw(`user_id as "userId", node_id as "nodeId", can_write as "canWrite", archived,
  written_blob_id as "writtenBlobId"`);

export async function insertToken(
  tx: TenantDb,
  tenantId: TenantId,
  t: { hash: Buffer; userId: string; nodeId: string; canWrite: boolean; ttlSeconds: number },
): Promise<Date> {
  const result = await tx.execute<{ expiresAt: string | Date }>(sql`
    insert into drive.edit_tokens (tenant_id, token_hash, user_id, node_id, can_write, expires_at)
    values (${tenantId}, ${t.hash}, ${t.userId}, ${t.nodeId}, ${t.canWrite},
            clock_timestamp() + make_interval(secs => ${t.ttlSeconds}))
    returning expires_at as "expiresAt"`);
  const at = result.rows[0]?.expiresAt;
  if (at === undefined) throw new Error("insertion du jeton d'édition sans résultat");
  return at instanceof Date ? at : new Date(at);
}

/** Jeton valide, ou null s'il est inconnu, supprimé ou expiré. */
export async function findToken(tx: TenantDb, hash: Buffer): Promise<EditToken | null> {
  const result = await tx.execute<EditToken & Record<string, unknown>>(sql`
    select ${TOKEN} from drive.edit_tokens
     where token_hash = ${hash} and expires_at > clock_timestamp()`);
  return result.rows[0] ?? null;
}

/** Comme findToken, et garde la ligne jusqu'à la fin de la transaction : une révocation attend. */
export async function holdToken(tx: TenantDb, hash: Buffer): Promise<EditToken | null> {
  const result = await tx.execute<EditToken & Record<string, unknown>>(sql`
    select ${TOKEN} from drive.edit_tokens
     where token_hash = ${hash} and expires_at > clock_timestamp() for update`);
  return result.rows[0] ?? null;
}

/** Retient le contenu écrit par ce jeton, et s'il a fait archiver le précédent. */
export async function recordWrite(
  tx: TenantDb,
  hash: Buffer,
  write: { blobId: string; archived: boolean },
): Promise<void> {
  await tx.execute(sql`
    update drive.edit_tokens
       set written_blob_id = ${write.blobId}, archived = archived or ${write.archived}
     where token_hash = ${hash}`);
}

export async function deleteToken(tx: TenantDb, hash: Buffer): Promise<void> {
  await tx.execute(sql`delete from drive.edit_tokens where token_hash = ${hash}`);
}

export async function deleteTokensOf(tx: TenantDb, nodeId: string): Promise<void> {
  await tx.execute(sql`delete from drive.edit_tokens where node_id = ${nodeId}::uuid`);
}

/**
 * Supprime les jetons et verrous expirés du tenant. Ils peuvent être dans d'autres arbres que celui
 * verrouillé : une ligne déjà prise est laissée à la prochaine fois, pour ne jamais attendre.
 */
export async function deleteExpired(tx: TenantDb): Promise<void> {
  await tx.execute(sql`
    delete from drive.edit_tokens where (tenant_id, token_hash) in (
      select tenant_id, token_hash from drive.edit_tokens
       where expires_at <= clock_timestamp() for update skip locked)`);
  await tx.execute(sql`
    delete from drive.edit_locks where (tenant_id, node_id) in (
      select tenant_id, node_id from drive.edit_locks
       where expires_at <= clock_timestamp() for update skip locked)`);
}

export interface EditLock {
  lockId: string;
  archived: boolean;
  /** Le dernier enregistrement sous ce verrou a été refusé (O6). */
  refused: boolean;
}

/** Verrou du fichier, ou null s'il n'y en a pas ou s'il a expiré. */
export async function liveLock(tx: TenantDb, nodeId: string): Promise<EditLock | null> {
  const result = await tx.execute<EditLock & Record<string, unknown>>(sql`
    select lock_id as "lockId", archived, refused from drive.edit_locks
     where node_id = ${nodeId}::uuid and expires_at > clock_timestamp()`);
  return result.rows[0] ?? null;
}

/** Fin du verrou vivant du fichier, ou null s'il n'y en a pas ou s'il a expiré. */
export async function liveLockEnd(tx: TenantDb, nodeId: string): Promise<Date | null> {
  const result = await tx.execute<{ expiresAt: string | Date }>(sql`
    select expires_at as "expiresAt" from drive.edit_locks
     where node_id = ${nodeId}::uuid and expires_at > clock_timestamp()`);
  const at = result.rows[0]?.expiresAt;
  if (at === undefined) return null;
  return at instanceof Date ? at : new Date(at);
}

/** Pose, prolonge ou remplace le verrou du fichier ; l'appelant a vérifié qu'il en a le droit. */
export async function putLock(
  tx: TenantDb,
  tenantId: TenantId,
  nodeId: string,
  lock: EditLock,
  ttlSeconds: number,
): Promise<void> {
  await tx.execute(sql`
    insert into drive.edit_locks (tenant_id, node_id, lock_id, archived, refused, expires_at)
    values (${tenantId}, ${nodeId}, ${lock.lockId}, ${lock.archived}, ${lock.refused},
            clock_timestamp() + make_interval(secs => ${ttlSeconds}))
    on conflict (tenant_id, node_id) do update
       set lock_id = excluded.lock_id, archived = excluded.archived,
           refused = excluded.refused, expires_at = excluded.expires_at`);
}

/** Un enregistrement a été refusé sous ce verrou. Sans effet s'il n'est plus en place, ou si un contenu a été écrit
 * depuis le numéro d'ordre `order`. */
export async function markLockRefused(
  tx: TenantDb,
  nodeId: string,
  lockId: string,
  order: string,
): Promise<void> {
  await tx.execute(sql`
    update drive.edit_locks set refused = true
     where node_id = ${nodeId}::uuid and lock_id = ${lockId}
       and exists (select 1 from drive.nodes n
                    where n.node_id = ${nodeId}::uuid and coalesce(n.save_seq, 0) <= ${order}::bigint)`);
}

/** Un contenu a été écrit sous ce verrou. Ne prolonge pas sa durée. */
export async function markLockSaved(tx: TenantDb, nodeId: string): Promise<void> {
  await tx.execute(
    sql`update drive.edit_locks set archived = true, refused = false where node_id = ${nodeId}::uuid`,
  );
}

export async function deleteLock(tx: TenantDb, nodeId: string): Promise<void> {
  await tx.execute(sql`delete from drive.edit_locks where node_id = ${nodeId}::uuid`);
}

/**
 * Vrai si le nœud ou l'un de ses descendants porte un verrou vivant. On remonte depuis les verrous,
 * peu nombreux, plutôt que de parcourir le sous-arbre.
 */
export async function subtreeInUse(tx: TenantDb, nodeId: string): Promise<boolean> {
  const result = await tx.execute(sql`
    with recursive up(id, lvl) as (
      select node_id, 1 from drive.edit_locks where expires_at > clock_timestamp()
      union all
      select n.parent_id, up.lvl + 1 from up join drive.nodes n on n.node_id = up.id
       where n.parent_id is not null and up.lvl <= ${MAX_DEPTH}
    )
    select 1 from up where id = ${nodeId}::uuid limit 1`);
  return result.rows.length > 0;
}

/** Les fichiers verrouillés parmi ce nœud et ses descendants : on remonte depuis les verrous, comme `subtreeInUse`. */
export async function locksUnder(tx: TenantDb, nodeId: string): Promise<string[]> {
  const result = await tx.execute<{ id: string }>(sql`
    with recursive up(locked, id, lvl) as (
      select node_id, node_id, 1 from drive.edit_locks where expires_at > clock_timestamp()
      union all
      select up.locked, n.parent_id, up.lvl + 1 from up join drive.nodes n on n.node_id = up.id
       where n.parent_id is not null and up.lvl <= ${MAX_DEPTH}
    )
    select distinct locked as id from up where id = ${nodeId}::uuid`);
  return result.rows.map((r) => r.id);
}

/** Qui a ce fichier ouvert en modification, d'après les jetons encore valables. */
export async function writersOf(tx: TenantDb, nodeId: string): Promise<string[]> {
  const result = await tx.execute<{ id: string }>(sql`
    select distinct user_id as id from drive.edit_tokens
     where node_id = ${nodeId}::uuid and can_write and expires_at > clock_timestamp()`);
  return result.rows.map((r) => r.id);
}

/**
 * Supprime tous les jetons et verrous du tenant. Le verrou de table attend les écritures en cours
 * (holdToken) et bloque les suivantes : aucune session ne repose de verrou pendant la révocation.
 */
export async function deleteAll(tx: TenantDb): Promise<{ tokens: number; locks: number }> {
  await tx.execute(sql`lock table drive.edit_tokens in exclusive mode`);
  const count = async (table: string): Promise<number> => {
    const result = await tx.execute<{ n: number }>(sql`
      with gone as (delete from ${sql.raw(table)} returning 1) select count(*)::int as n from gone`);
    return result.rows[0]?.n ?? 0;
  };
  return { tokens: await count('drive.edit_tokens'), locks: await count('drive.edit_locks') };
}
