// API publique du module drive (couche 4) : fichiers, dossiers, corbeille, quota (D-42 à D-48).
import { join } from 'node:path';

export {
  createDriveModule,
  type DownloadResponse,
  type DriveApi,
  type DriveNode,
  type DriveNodeWithPath,
  type DrivePage,
  type DriveShare,
  type DriveUsage,
  type DriveVersion,
  MAX_FAVORITES,
  MAX_OPEN_UPLOADS,
  MAX_SHARES,
  MAX_TICKET_USES,
  type ShareSubject,
  PREVIEW_TICKET_MAX_USES,
  PREVIEW_TICKET_TTL_SECONDS,
} from './application/drive.ts';
export type { ScanSummary } from './infra/scans.ts';
export type { ScanView } from './application/drive.ts';
export {
  DOWNLOAD_SECURITY_HEADERS,
  DRIVE_MODULE,
  type DriveActor,
  type DriveDeps,
  TICKET_TTL_SECONDS,
} from './application/access.ts';
export {
  ARCHIVE_MAX_BYTES,
  ARCHIVE_MAX_ENTRIES,
  ARCHIVE_MAX_TICKET_USES,
  type ArchiveApi,
  type ArchiveLink,
  type ArchiveSkipped,
} from './application/archives.ts';
export {
  type ArchiveJob,
  type ArchiveJobError,
  type ArchiveJobsApi,
  type ArchiveJobState,
  MAX_OPEN_JOBS,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
} from './application/archive-jobs.ts';
export {
  createOfficeModule,
  createOfficeRevocation,
  EDIT_TOKEN_TTL_SECONDS,
  LOCK_TTL_SECONDS,
  type LockResult,
  type OfficeApi,
  type OfficeFile,
  type OfficeRevocation,
  type OfficeSession,
} from './application/office.ts';
export {
  createTextModule,
  TEXT_LOCK_TTL_SECONDS,
  type TextApi,
  type TextFile,
  type TextHolder,
  type TextKind,
} from './application/text.ts';
export { MAX_TEXT_BYTES, type TextContent, type TextFormat } from './domain/text-content.ts';
export {
  ADMIN_RELEASER,
  BACKFILL_BATCH,
  type AdminReleaseResult,
  createDriveScanAdmin,
  type DriveScanAdmin,
  RELEASE_REASONS,
  type ReleaseReason,
  type RescanTarget,
} from './application/scan-admin.ts';
export { EDITABLE_FORMATS, type EditableFormats, MAX_EDITABLE_BYTES } from './domain/office.ts';
export { type DocumentKind } from './office/templates.ts';
export {
  type EditorRelay,
  type EditorRelayLimits,
  isEditorSocket,
  registerEditorRelay,
} from './http/editor-relay.ts';
export {
  createOfficeDiscovery,
  type OfficeDiscovery,
  OfficeDiscoveryError,
} from './infra/office/discovery.ts';
export {
  FILE_TYPES,
  type FileType,
  fileTypeOf,
  SEARCH_TYPES,
  type SearchType,
} from './domain/file-type.ts';
export {
  DailyVolumeError,
  ArchiveTooLargeError,
  DepthLimitError,
  FavoriteLimitError,
  ViewTimeoutError,
  FileInUseError,
  FileTooLargeError,
  MoveCycleError,
  MoveOutOfShareError,
  NameTakenError,
  NotEditableError,
  NotFoundError,
  NotProtectableError,
  NotReleasableError,
  PreviewUnavailableError,
  QuotaExceededError,
  RevocationIncompleteError,
  ScanBlockedError,
  ShareLimitError,
  StaleSessionError,
  TextChangedError,
  TextInUseError,
  TooManyJobsError,
  TooManyNodesError,
  TooManyUploadsError,
  UnknownSubjectError,
  UploadNotPendingError,
  UploadSizeMismatchError,
} from './domain/errors.ts';
export {
  blobKey,
  BlobNotFoundError,
  type BlobStorage,
  createS3BlobStorage,
  type S3BlobStorage,
  type S3BlobStorageConfig,
} from './infra/s3/blob-storage.ts';
export {
  MAX_DOCUMENT_PASSWORD_BYTES,
  MAX_PROTECTABLE_BYTES,
  PROTECTABLE_EXTENSIONS,
} from './domain/protection.ts';
export { InvalidNameError, normalizeName, type NameRule, withCopySuffix } from './domain/names.ts';

export {
  BLOB_RESCAN,
  BLOB_STORED,
  BLOBS_DISCARDED,
  type BlobScan,
  blobScanSchema,
  type BlobsDiscarded,
  DISCARD_DELAY_SECONDS,
  SCAN_EVENT_TYPES,
} from './events.ts';
export {
  type BlobOrigin,
  type ContentUse,
  scanAccess,
  type ScanReason,
  type ScanRefusal,
  type ScanState,
  type ScanStatus,
} from './domain/scan.ts';
export {
  loadContentOrigin,
  loadDriveStorageConfig,
  loadOfficeConfig,
  type OfficeConfig,
} from './config.ts';
export { createDriveHandlers } from './jobs/discard-blobs.ts';
export {
  createDriveScanHandlers,
  ScanFailedError,
  type ScanLane,
  type ScanLogger,
  scanTimeoutMs,
  SCAN_LEASE_SECONDS,
  SCAN_TIMEOUT_CAP_MS,
  CLAMD_MAX_SCAN_TIME_MS,
} from './jobs/scan-blob.ts';
export {
  type ClamdResult,
  createClamdScanner,
  parseClamdUrl,
  type Scanner,
} from './infra/clamav/clamd.ts';
export { classify, type ScanOutcome, type Verdict } from './domain/verdict.ts';
export { JPEG_SCAN_LIMIT, type MediaInfo, type MediaType, sniffMedia } from './domain/media.ts';

/** Dossier des migrations SQL du module (provisioning et migration : outils et tests). */
export const DRIVE_MIGRATIONS_DIR = join(import.meta.dirname, 'migrations');
export {
  DEFAULT_DRIVE_LIMITS,
  type DriveLimits,
  redactDownloadTicket,
  registerDriveRoutes,
} from './http/routes.ts';
export {
  createTransferGate,
  PREVIEW_MAX_CONCURRENT_PER_USER,
  type TransferGate,
} from './http/transfers.ts';
export {
  PREVIEW_CORS_HEADERS,
  PREVIEW_PATH,
  registerDriveContentRoutes,
} from './http/content-routes.ts';
export { DEFAULT_WOPI_LIMITS, registerWopiRoutes, type WopiLimits } from './http/wopi-routes.ts';
