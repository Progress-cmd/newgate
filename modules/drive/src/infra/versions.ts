// Versions des fichiers et remplacement du contenu courant (D-87). Toujours dans une transaction
// withTenant qui tient le verrou de l'arbre.
import { newId, type TenantDb, type TenantId } from '@newgate/platform';
import { sql } from 'drizzle-orm';
import type { ScanSummary } from './scans.ts';
import { forget } from './uploads.ts';
import type { ScanState } from '../domain/scan.ts';

/** Versions gardées par fichier, en plus du contenu courant. */
export const MAX_VERSIONS = 30;

export interface VersionRow {
  /** null : le contenu courant. */
  versionId: string | null;
  sizeBytes: number;
  authorId: string;
  at: Date;
  /** Analyse du contenu de cette version. */
  /** Déposant du contenu (`created_by`), nul pour un contenu d'avant la 1.3. */
  depositorId: string | null;
  scan: ScanSummary & Pick<ScanState, 'origin' | 'readThrough'>;
}

/** Contenu courant du fichier, puis ses versions, de la plus récente à la plus ancienne. */
export async function listVersions(tx: TenantDb, nodeId: string): Promise<VersionRow[]> {
  const result = await tx.execute<{
    versionId: string | null;
    sizeBytes: string;
    authorId: string;
    at: string | Date;
    status: ScanSummary['status'];
    reason: ScanSummary['reason'];
    signature: string | null;
    released: boolean;
    origin: ScanState['origin'];
    readThrough: boolean;
    depositorId: string | null;
  }>(sql`
    select v.version_id as "versionId", v.size_bytes::text as "sizeBytes", v.author_id as "authorId", v.at,
           b.scan_status as status, b.scan_reason as reason, b.scan_signature as signature,
           b.released_at is not null as released, b.origin,
           b.read_through as "readThrough", b.created_by::text as "depositorId"
      from (
        select null::uuid as version_id, tenant_id, blob_id, size_bytes,
               coalesce(content_author_id, owner_id) as author_id,
               coalesce(content_at, created_at) as at, null::timestamptz as archived
          from drive.nodes where node_id = ${nodeId}::uuid and kind = 'file'
        union all
        select version_id, tenant_id, blob_id, size_bytes, author_id, content_at, created_at
          from drive.versions where node_id = ${nodeId}::uuid) v
      join drive.blobs b on b.tenant_id = v.tenant_id and b.blob_id = v.blob_id
     order by v.archived desc nulls first, v.version_id desc`);
  return result.rows.map(({ status, reason, signature, released, origin, readThrough, ...r }) => ({
    ...r,
    sizeBytes: Number(r.sizeBytes),
    at: r.at instanceof Date ? r.at : new Date(r.at),
    scan: { status, reason, signature, released, origin, readThrough },
  }));
}

/** Numéro d'ordre d'un enregistrement qui commence, plus grand que tous les précédents. */
export async function nextSaveSeq(tx: TenantDb): Promise<string> {
  const result = await tx.execute<{ seq: string }>(
    sql`select nextval('drive.save_order')::text as seq`,
  );
  const seq = result.rows[0]?.seq;
  if (seq === undefined) throw new Error('séquence des enregistrements sans résultat');
  return seq;
}

/** Contenu courant d'un fichier ; null si ce n'est pas un fichier. */
export async function currentContent(
  tx: TenantDb,
  nodeId: string,
): Promise<{
  blobId: string;
  sizeBytes: number;
  sha256: string;
  at: Date;
  saveSeq: string | null;
} | null> {
  const result = await tx.execute<{
    blobId: string;
    sizeBytes: string;
    sha256: string;
    at: string | Date;
    saveSeq: string | null;
  }>(sql`
    select b.blob_id as "blobId", b.size_bytes::text as "sizeBytes",
           encode(b.sha256, 'hex') as sha256, coalesce(n.content_at, n.created_at) as at,
           n.save_seq::text as "saveSeq"
      from drive.nodes n
      join drive.blobs b on b.tenant_id = n.tenant_id and b.blob_id = n.blob_id
     where n.node_id = ${nodeId}::uuid`);
  const row = result.rows[0];
  return row === undefined
    ? null
    : {
        ...row,
        sizeBytes: Number(row.sizeBytes),
        at: row.at instanceof Date ? row.at : new Date(row.at),
      };
}

/**
 * Contenu d'une version de ce fichier ; null si elle n'existe pas. Pour un ticket, verrouiller
 * d'abord le fichier (tickets.currentBlob) : un élagage en cours est alors attendu.
 */
export async function versionContent(
  tx: TenantDb,
  nodeId: string,
  versionId: string,
): Promise<{ blobId: string; sizeBytes: number } | null> {
  const result = await tx.execute<{ blobId: string; sizeBytes: string }>(sql`
    select blob_id as "blobId", size_bytes::text as "sizeBytes" from drive.versions
     where node_id = ${nodeId}::uuid and version_id = ${versionId}::uuid`);
  const row = result.rows[0];
  return row === undefined ? null : { ...row, sizeBytes: Number(row.sizeBytes) };
}

/**
 * Supprime, parmi ces contenus, ceux que ni un fichier ni une version ne citent. Rend ceux qu'il
 * faut effacer de S3 et leur taille ; l'appelant met le quota à jour.
 */
export async function releaseBlobs(
  tx: TenantDb,
  blobIds: readonly string[],
): Promise<{ blobIds: string[]; bytes: number }> {
  if (blobIds.length === 0) return { blobIds: [], bytes: 0 };
  // Un seul paramètre (tableau) : une liste dépasserait vite les 65 535 paramètres de Postgres.
  const gone = await tx.execute<{ blobId: string; sizeBytes: string }>(sql`
    delete from drive.blobs b
     where b.blob_id = any(${`{${blobIds.join(',')}}`}::uuid[])
       and not exists (select 1 from drive.nodes n
                        where n.tenant_id = b.tenant_id and n.blob_id = b.blob_id)
       and not exists (select 1 from drive.versions v
                        where v.tenant_id = b.tenant_id and v.blob_id = b.blob_id)
    returning blob_id as "blobId", size_bytes::text as "sizeBytes"`);
  return {
    blobIds: gone.rows.map((r) => r.blobId),
    bytes: gone.rows.reduce((sum, r) => sum + Number(r.sizeBytes), 0),
  };
}

/**
 * Pose un contenu déjà enregistré dans blobs comme contenu courant du fichier. L'ancien devient une
 * version (`archive`) ou est libéré. Au-delà de MAX_VERSIONS partent d'abord les versions dont le
 * contenu existe encore ailleurs (le fichier ou une version plus récente, après une restauration),
 * puis la plus ancienne : restaurer ne fait ainsi perdre aucun contenu. Le quota est à jour au
 * retour ; l'appelant publie l'effacement de `orphanBlobIds`.
 *
 * `saveSeq` est le numéro d'ordre de l'enregistrement (nextSaveSeq). Sans lui (restauration), un
 * nouveau numéro est pris : tout enregistrement commencé avant est dépassé.
 */
export async function replaceContent(
  tx: TenantDb,
  tenantId: TenantId,
  nodeId: string,
  next: { blobId: string; sizeBytes: number; authorId: string; saveSeq?: string },
  opts: { archive: boolean },
): Promise<{ orphanBlobIds: string[]; at: Date }> {
  const current = await tx.execute<{ blobId: string }>(sql`
    select blob_id as "blobId" from drive.nodes
     where node_id = ${nodeId}::uuid and kind = 'file' for update`);
  const old = current.rows[0]?.blobId;
  if (old === undefined) throw new Error('fichier introuvable au remplacement de son contenu');
  if (opts.archive) {
    await tx.execute(sql`
      insert into drive.versions
        (tenant_id, version_id, node_id, blob_id, size_bytes, author_id, content_at)
      select tenant_id, ${newId()}::uuid, node_id, blob_id, size_bytes,
             coalesce(content_author_id, owner_id), coalesce(content_at, created_at)
        from drive.nodes where tenant_id = ${tenantId} and node_id = ${nodeId}::uuid`);
  }
  const updated = await tx.execute<{ at: string | Date }>(sql`
    update drive.nodes
       set blob_id = ${next.blobId}, size_bytes = ${next.sizeBytes},
           content_author_id = ${next.authorId}, content_at = clock_timestamp(), updated_at = now(),
           save_seq = coalesce(${next.saveSeq ?? null}::bigint, nextval('drive.save_order'))
     where node_id = ${nodeId}::uuid
    returning content_at as at`);
  const at = updated.rows[0]?.at;
  if (at === undefined) throw new Error('fichier disparu au remplacement de son contenu');
  const dropped = await tx.execute<{ blobId: string }>(sql`
    delete from drive.versions where version_id in (
      select version_id from (
        select version_id, created_at,
               blob_id = ${next.blobId}::uuid or row_number() over (
                 partition by blob_id order by created_at desc, version_id desc) > 1 as duplicate
          from drive.versions where node_id = ${nodeId}::uuid) v
       order by duplicate, created_at desc, version_id desc offset ${MAX_VERSIONS})
    returning blob_id as "blobId"`);
  const released = await releaseBlobs(tx, [old, ...dropped.rows.map((r) => r.blobId)]);
  await forget(tx, released.bytes);
  return { orphanBlobIds: released.blobIds, at: new Date(at) };
}
