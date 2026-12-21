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
