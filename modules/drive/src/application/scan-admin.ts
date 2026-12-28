// Administration de l'analyse (D-90, D-93) : libération d'un contenu et nouvelle analyse, sans S3 ni éditeur,
// pour les commandes `core admin drive …`. Hors de toute route : aucun utilisateur n'y accède.
import { type ModuleDatabase, parseTenantId, publishEvent, type TenantId } from '@newgate/platform';
import { sql } from 'drizzle-orm';
import type { ScanStatus } from '../domain/scan.ts';
import { PREVIEW_LIMITS } from '../domain/preview.ts';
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

/** Contenus remis en file à chaque transaction du rattrapage (D-93). */
export const BACKFILL_BATCH = 500;

export interface DriveScanAdmin {
  /**
   * Rattrapage (D-93) : publie `drive.blob.rescan` pour chaque contenu `pending` jamais mis en file
   * (`scan_queued_at` nul), contenus courants d'abord, puis versions, par lots de `BACKFILL_BATCH` transactions
   * courtes. Chaque lot pose `scan_queued_at` dans la transaction qui publie : une reprise ne republie rien. Ne
   * touche ni au statut ni à `scan_seq`. `afterBatch` (tests) est appelé après chaque lot validé. Rend le nombre
   * de contenus mis en file.
   */
  backfill(tenantId: TenantId, hooks?: { afterBatch?: (queued: number) => void }): Promise<number>;
  /**
   * Fait relire les contenus sains d'avant la seconde lecture (D-122) : nouvelle génération, statut inchangé, donc
   * utilisables en attendant. Un contenu déjà remis en file n'est pas repris.
   */
  secondRead(
    tenantId: TenantId,
    hooks?: { afterBatch?: (queued: number) => void },
  ): Promise<number>;
  /**
   * Fait relire les contenus sains dont on ne sait pas s'ils portent des macros, d'avant D-125, comme `secondRead`.
   */
  macros(tenantId: TenantId, hooks?: { afterBatch?: (queued: number) => void }): Promise<number>;
  /**
   * Fait relire les contenus que la seconde lecture n'avait pas pu lire en entier, d'avant D-126 : elle lit maintenant
   * les anciens documents Office à archives morcelées. Un contenu libéré qui reste illisible est à libérer de nouveau.
   */
  oldDocuments(
    tenantId: TenantId,
    hooks?: { afterBatch?: (queued: number) => void },
  ): Promise<number>;
  /** Fait relire les petits contenus sains sans type, d'avant l'aperçu des textes (D-127), comme `secondRead`. */
  texts(tenantId: TenantId, hooks?: { afterBatch?: (queued: number) => void }): Promise<number>;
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

  /** Remet en file les contenus choisis, nouvelle génération, par lots : un par transaction. */
  async function requeue(
    id: TenantId,
    where: ReturnType<typeof sql>,
    afterBatch?: (queued: number) => void,
  ): Promise<number> {
    // Repris après le plus grand identifiant déjà vu : un contenu remis en file garde son statut, et resterait
    // sélectionné sans cette borne.
    let after = '00000000-0000-0000-0000-000000000000';
    let total = 0;
    for (;;) {
      const done = await db.withTenant(id, async (tx) => {
        const rows = await tx.execute<{ blobId: string; seq: string }>(sql`
          update drive.blobs set scan_seq = scan_seq + 1, scan_queued_at = now()
           where blob_id in (select blob_id from drive.blobs
                              where ${where} and blob_id > ${after}::uuid
                              order by blob_id limit ${RESCAN_BATCH})
          returning blob_id::text as "blobId", scan_seq::text as seq`);
        for (const { blobId, seq } of rows.rows) {
          const payload: BlobScan = { blobId, seq: Number(seq) };
          await publishEvent(tx, DRIVE_MODULE, { type: BLOB_RESCAN, payload });
        }
        return rows.rows.map((r) => r.blobId);
      });
      if (done.length === 0) return total;
      total += done.length;
      after = done.reduce((max, blobId) => (blobId > max ? blobId : max), after);
      afterBatch?.(done.length);
    }
  }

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

    async backfill(tenantId, hooks) {
      const id = parseTenantId(tenantId);
      let total = 0;
      // Deux passes, chacune par curseur sur `blob_id` (ordre de la clé primaire, sans tri de l'arriéré à chaque lot) :
      // les contenus courants (cités par un fichier), puis tous ceux qui restent (versions) sans autre filtre.
      for (const current of [true, false]) {
        let after = '00000000-0000-0000-0000-000000000000';
        for (;;) {
          const queued = await db.withTenant(id, async (tx) => {
            const cited = sql`exists (select 1 from drive.nodes n
                                       where n.tenant_id = b.tenant_id and n.blob_id = b.blob_id
                                         and n.blob_id > ${after}::uuid)`;
            // Le lot est choisi (clé primaire, verrouillé), puis mis à jour par ses clés : une jointure `update … from`
            // lit tout le tenant à chaque lot (parcours séquentiel), donc un coût quadratique.
            const picked = await tx.execute<{ blobId: string }>(sql`
              select b.blob_id::text as "blobId" from drive.blobs b
               where b.scan_status = 'pending' and b.scan_queued_at is null
                 and b.blob_id > ${after}::uuid
                 ${current ? sql`and ${cited}` : sql``}
               order by b.blob_id
               limit ${BACKFILL_BATCH}
               for update of b skip locked`);
            if (picked.rows.length === 0) return [];
            const rows = await tx.execute<{ blobId: string; seq: string }>(sql`
              update drive.blobs set scan_queued_at = now()
               where blob_id = any(${`{${picked.rows.map((r) => r.blobId).join(',')}}`}::uuid[])
              returning blob_id::text as "blobId", scan_seq::text as seq`);
            for (const { blobId, seq } of rows.rows) {
              const payload: BlobScan = { blobId, seq: Number(seq) };
              await publishEvent(tx, DRIVE_MODULE, { type: BLOB_RESCAN, payload });
            }
            return rows.rows.map((r) => r.blobId);
          });
          if (queued.length === 0) break;
          total += queued.length;
          after = queued.reduce((max, blobId) => (blobId > max ? blobId : max), after);
          hooks?.afterBatch?.(queued.length);
        }
      }
      return total;
    },

    async secondRead(tenantId, hooks) {
      const old = sql`scan_status = 'clean' and not read_through and scanned_seq = scan_seq`;
      return requeue(parseTenantId(tenantId), old, hooks?.afterBatch);
    },

    async macros(tenantId, hooks) {
      const old = sql`scan_status = 'clean' and macros is null and scanned_seq = scan_seq`;
      return requeue(parseTenantId(tenantId), old, hooks?.afterBatch);
    },

    async oldDocuments(tenantId, hooks) {
      const refused = sql`scan_status = 'unscannable' and scan_reason = 'limits' and scanned_seq = scan_seq`;
      return requeue(parseTenantId(tenantId), refused, hooks?.afterBatch);
    },

    async texts(tenantId, hooks) {
      const untyped = sql`scan_status = 'clean' and media_type is null and scanned_seq = scan_seq
                          and size_bytes <= ${PREVIEW_LIMITS.textBytes}`;
      return requeue(parseTenantId(tenantId), untyped, hooks?.afterBatch);
    },

    async rescan(tenantId, target) {
      const id = parseTenantId(tenantId);
      return 'blobId' in target
        ? requeue(id, sql`blob_id = ${target.blobId}::uuid`)
        : requeue(id, sql`scan_status = ${target.status}`);
    },
  };
}
