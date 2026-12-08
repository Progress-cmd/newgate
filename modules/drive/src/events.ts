// Événements publiés par le module drive (outbox, D-31) : identifiants seulement.
import { z } from 'zod';

/** Contenus à effacer de S3 : corbeille vidée, session abandonnée ou expirée (D-48). */
export const BLOBS_DISCARDED = 'drive.blobs.discarded';
export const DISCARD_BATCH = 500;

export const blobsDiscardedSchema = z
  .object({ blobIds: z.array(z.uuid()).min(1).max(DISCARD_BATCH) })
  .strict();
export type BlobsDiscarded = z.infer<typeof blobsDiscardedSchema>;
