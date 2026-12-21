// Événements publiés par le module drive (outbox, D-31) : identifiants seulement.
import { z } from 'zod';

/** Contenus à effacer de S3 : corbeille vidée, session abandonnée ou expirée (D-48). */
export const BLOBS_DISCARDED = 'drive.blobs.discarded';
export const DISCARD_BATCH = 500;
/**
 * Délai avant l'effacement d'un contenu : 48 h, pour que la sauvegarde de la veille retrouve tout ce
 * qu'une restauration réclame (D-92). Le quota est rendu tout de suite, l'objet reste.
 */
export const DISCARD_DELAY_SECONDS = 172_800;

export const blobsDiscardedSchema = z
  .object({ blobIds: z.array(z.uuid()).min(1).max(DISCARD_BATCH) })
  .strict();
export type BlobsDiscarded = z.infer<typeof blobsDiscardedSchema>;
