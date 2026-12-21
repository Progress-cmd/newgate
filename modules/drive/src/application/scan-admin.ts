// Administration de l'analyse (D-90, D-93) : libération d'un contenu et nouvelle analyse, sans S3 ni éditeur,
// pour les commandes `core admin drive …`. Hors de toute route : aucun utilisateur n'y accède.
import { type ModuleDatabase, parseTenantId, publishEvent, type TenantId } from '@newgate/platform';
import { sql } from 'drizzle-orm';
import type { ScanStatus } from '../domain/scan.ts';
import { BLOB_RESCAN, type BlobScan, DRIVE_MODULE } from '../events.ts';
import * as scans from '../infra/scans.ts';

/** Raisons de libération par l'administration : liste fermée, jamais de texte libre au journal. */
export const RELEASE_REASONS = ['false-positive', 'owner-request', 'test'] as const;
export type ReleaseReason = (typeof RELEASE_REASONS)[number];

/** Auteur d'une libération par l'administration : aucun utilisateur (`released_by` n'accepte pas le nul). */
export const ADMIN_RELEASER = '00000000-0000-0000-0000-000000000000';

export type AdminReleaseResult =
  'released' | 'already-released' | 'not-found' | 'not-releasable' | 'changed';

export type RescanTarget = { blobId: string } | { status: ScanStatus };

/** Contenus remis en file à chaque transaction d'un rescan par statut. */
const RESCAN_BATCH = 500;

export interface DriveScanAdmin {
  /** Libère un `infected` ou un `unscannable` (sauf `too_large`) : seul chemin pour un infected (D-90). */
  release(tenantId: TenantId, blobId: string): Promise<AdminReleaseResult>;
  /**
   * Incrémente `scan_seq`, pose `scan_queued_at` et publie `drive.blob.rescan`, dans la même transaction, **sans
   * changer le statut** (D-93). Rend le nombre de contenus remis en file.
   */
  rescan(tenantId: TenantId, target: RescanTarget): Promise<number>;
}

export function createDriveScanAdmin(deps: { db: ModuleDatabase }): DriveScanAdmin {
  const { db } = deps;
  return {
    async release(tenantId, blobId) {
      const id = parseTenantId(tenantId);
      return db.withTenant(id, async (tx) => {
        const state = await scans.releaseStateOf(tx, blobId);
        if (state === null) return 'not-found';
        if (state.released) return 'already-released';
        const releasable =
          state.status === 'infected' ||
          (state.status === 'unscannable' && state.reason !== 'too_large');
        if (!releasable) return 'not-releasable';
        return (await scans.markReleased(tx, blobId, ADMIN_RELEASER, state))
          ? 'released'
          : 'changed';
      });
    },

    async rescan(tenantId, target) {
      const id = parseTenantId(tenantId);
      const queue = async (where: ReturnType<typeof sql>, limit: number): Promise<string[]> =>
        db.withTenant(id, async (tx) => {
          const rows = await tx.execute<{ blobId: string; seq: string }>(sql`
            update drive.blobs set scan_seq = scan_seq + 1, scan_queued_at = now()
             where blob_id in (select blob_id from drive.blobs where ${where} order by blob_id limit ${limit})
            returning blob_id::text as "blobId", scan_seq::text as seq`);
          for (const { blobId, seq } of rows.rows) {
            const payload: BlobScan = { blobId, seq: Number(seq) };
            await publishEvent(tx, DRIVE_MODULE, { type: BLOB_RESCAN, payload });
          }
          return rows.rows.map((r) => r.blobId);
        });
      if ('blobId' in target) return (await queue(sql`blob_id = ${target.blobId}::uuid`, 1)).length;
      // Par statut : un lot par transaction, repris après le plus grand identifiant déjà vu. Un contenu remis en
      // file garde son statut : il resterait sélectionné sans cette borne.
      let after = '00000000-0000-0000-0000-000000000000';
      let total = 0;
      for (;;) {
        const done = await queue(
          sql`scan_status = ${target.status} and blob_id > ${after}::uuid`,
          RESCAN_BATCH,
        );
        if (done.length === 0) return total;
        total += done.length;
        after = done.reduce((max, blobId) => (blobId > max ? blobId : max), after);
      }
    },
  };
}
