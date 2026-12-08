// API publique du module drive (couche 4) : fichiers, dossiers, corbeille, quota (D-42 à D-48).
import { join } from 'node:path';

export {
  BLOBS_DISCARDED,
  createDriveModule,
  DOWNLOAD_SECURITY_HEADERS,
  type DownloadResponse,
  DRIVE_MODULE,
  type DriveActor,
  type DriveApi,
  type DriveNode,
  type DriveNodeWithPath,
  type DrivePage,
  type DriveUsage,
  MAX_OPEN_UPLOADS,
  MAX_TICKET_USES,
  TICKET_TTL_SECONDS,
} from './application/drive.ts';
export {
  DepthLimitError,
  FileTooLargeError,
  MoveCycleError,
  NameTakenError,
  NotFoundError,
  QuotaExceededError,
  TooManyUploadsError,
  UploadNotPendingError,
  UploadSizeMismatchError,
} from './domain/errors.ts';
export {
  blobKey,
  type BlobStorage,
  createS3BlobStorage,
  type S3BlobStorageConfig,
} from './infra/s3/blob-storage.ts';
export { InvalidNameError, normalizeName, type NameRule, withCopySuffix } from './domain/names.ts';

/** Dossier des migrations SQL du module (provisioning et migration : outils et tests). */
export const DRIVE_MIGRATIONS_DIR = join(import.meta.dirname, 'migrations');
