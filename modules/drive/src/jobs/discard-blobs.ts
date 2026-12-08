// Gestionnaire du worker pour drive.blobs.discarded (D-48) : efface les objets S3, de façon
// idempotente. Un échec (S3 indisponible) laisse l'événement à retenter, sans danger.
import { type EventHandlers, parseTenantId } from '@newgate/platform';
import { BLOBS_DISCARDED, blobsDiscardedSchema } from '../events.ts';
import { blobKey, type BlobStorage } from '../infra/s3/blob-storage.ts';

export function createDriveHandlers(deps: { storage: BlobStorage }): EventHandlers {
  return {
    [BLOBS_DISCARDED]: [
      async (event) => {
        const tenantId = parseTenantId(event.tenantId);
        const { blobIds } = blobsDiscardedSchema.parse(event.payload);
        for (const blobId of blobIds) {
          const key = blobKey(tenantId, blobId);
          await deps.storage.abortUploads(key);
          await deps.storage.delete(key);
        }
      },
    ],
  };
}
