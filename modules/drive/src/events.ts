// Événements publiés par le module drive (outbox, D-31) : identifiants seulement.
import { z } from 'zod';

/** Nom du module : schéma, rôles et outbox. */
export const DRIVE_MODULE = 'drive';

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

/**
 * Un contenu vient d'être créé (fin de téléversement, enregistrement de l'éditeur, document vierge) : à analyser
 * (D-89). `seq` est la génération d'analyse du contenu (`scan_seq`).
 */
export const BLOB_STORED = 'drive.blob.stored';
/** Rattrapage et nouvelle analyse : traité par le même gestionnaire, après `BLOB_STORED` dans la voie (D-89). */
export const BLOB_RESCAN = 'drive.blob.rescan';
/** Événements de la voie d'analyse du worker, dans l'ordre de priorité. */
export const SCAN_EVENT_TYPES: readonly string[] = [BLOB_STORED, BLOB_RESCAN];

export const blobScanSchema = z
  .object({ blobId: z.uuid(), seq: z.number().int().positive() })
  .strict();
export type BlobScan = z.infer<typeof blobScanSchema>;
