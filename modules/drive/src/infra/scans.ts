// Statut d'analyse des contenus (D-89, D-90). Toujours dans une transaction withTenant.
import { publishEvent, type TenantDb } from '@newgate/platform';
import { sql } from 'drizzle-orm';
import type { ScanReason, ScanState, ScanStatus } from '../domain/scan.ts';
import { BLOB_STORED, type BlobScan, DRIVE_MODULE } from '../events.ts';

/** Annonce un contenu à analyser, dans la transaction qui l'a créé (génération 1). */
export async function announceStored(tx: TenantDb, blobId: string): Promise<void> {
  const payload: BlobScan = { blobId, seq: 1 };
  await publishEvent(tx, DRIVE_MODULE, { type: BLOB_STORED, payload });
}

/**
 * État d'analyse d'un contenu et son déposant (`created_by`, nul pour un contenu d'avant la 1.3 : l'appelant
 * retient alors le propriétaire du fichier). Null si le contenu n'existe pas, ou n'est pas celui du tenant.
 */
export async function scanStateOf(
  tx: TenantDb,
  blobId: string,
): Promise<{ scan: ScanState; depositorId: string | null } | null> {
  const result = await tx.execute<{
    status: ScanStatus;
    reason: ScanReason | null;
    signature: string | null;
    released: boolean;
    origin: ScanState['origin'];
    depositor: string | null;
  }>(sql`
    select scan_status as status, scan_reason as reason, scan_signature as signature,
           released_at is not null as released, origin, created_by::text as depositor
      from drive.blobs where blob_id = ${blobId}::uuid`);
  const row = result.rows[0];
  if (row === undefined) return null;
  return {
    scan: {
      status: row.status,
      reason: row.reason,
      signature: row.signature,
      released: row.released,
      origin: row.origin,
    },
    depositorId: row.depositor,
  };
}

/** Ce que l'API montre de l'analyse d'un contenu (le fichier montre celui de son contenu courant). */
export type ScanSummary = {
  status: ScanStatus;
  reason: ScanReason | null;
  signature: string | null;
  released: boolean;
};

/** Statut d'analyse du contenu courant de ces fichiers, par identifiant de fichier. */
export async function scansOfNodes(
  tx: TenantDb,
  nodeIds: readonly string[],
): Promise<Map<string, ScanSummary & { depositorId: string | null }>> {
  const found = new Map<string, ScanSummary & { depositorId: string | null }>();
  if (nodeIds.length === 0) return found;
  // Un seul paramètre (tableau) : une page de 200 éléments, mais aucune raison de multiplier les paramètres.
  const result = await tx.execute<ScanSummary & { nodeId: string; depositorId: string | null }>(sql`
    select n.node_id::text as "nodeId", b.scan_status as status, b.scan_reason as reason,
           b.scan_signature as signature, b.released_at is not null as released,
           b.created_by::text as "depositorId"
      from drive.nodes n
      join drive.blobs b on b.tenant_id = n.tenant_id and b.blob_id = n.blob_id
     where n.node_id = any(${`{${nodeIds.join(',')}}`}::uuid[])`);
  for (const { nodeId, ...summary } of result.rows) found.set(nodeId, summary);
  return found;
}

/** État lu avant une libération : le verdict et sa génération, pour que l'écriture ne s'applique qu'à eux. */
export type ReleaseState = {
  status: ScanStatus;
  reason: ScanReason | null;
  released: boolean;
  /** Génération du verdict (`scanned_seq`), nulle tant qu'aucun verdict n'est écrit. */
  scannedSeq: string | null;
  /** Déposant (`created_by`), nul pour un contenu d'avant la 1.3. */
  depositorId: string | null;
};

export async function releaseStateOf(tx: TenantDb, blobId: string): Promise<ReleaseState | null> {
  const result = await tx.execute<ReleaseState>(sql`
    select scan_status as status, scan_reason as reason, released_at is not null as released,
           scanned_seq::text as "scannedSeq", created_by::text as "depositorId"
      from drive.blobs where blob_id = ${blobId}::uuid`);
  return result.rows[0] ?? null;
}

/**
 * Libère le contenu, seulement s'il porte encore le verdict lu (statut et génération) : un verdict qui a changé
 * entre la lecture et l'écriture efface la libération côté gestionnaire d'analyse, et ne doit pas être libéré
 * ici sur la foi de l'ancien. Faux : l'état a changé (409 pour l'appelant).
 */
export async function markReleased(
  tx: TenantDb,
  blobId: string,
  by: string,
  read: Pick<ReleaseState, 'status' | 'scannedSeq'>,
): Promise<boolean> {
  const result = await tx.execute(sql`
    update drive.blobs set released_at = now(), released_by = ${by}::uuid
     where blob_id = ${blobId}::uuid and released_at is null
       and scan_status = ${read.status}
       and scanned_seq is not distinct from ${read.scannedSeq}::bigint`);
  return (result.rowCount ?? 0) > 0;
}
