// API publique du module drive (couche 4) : fichiers, dossiers, corbeille, quota (D-42 à D-48).
import { join } from 'node:path';

export {
  createDriveModule,
  DepthLimitError,
  DRIVE_MODULE,
  type DriveActor,
  type DriveApi,
  type DriveNode,
  type DriveNodeWithPath,
  type DrivePage,
  MoveCycleError,
  NameTakenError,
  NotFoundError,
} from './application/drive.ts';
export { InvalidNameError, normalizeName, type NameRule, withCopySuffix } from './domain/names.ts';

/** Dossier des migrations SQL du module (provisioning et migration : outils et tests). */
export const DRIVE_MIGRATIONS_DIR = join(import.meta.dirname, 'migrations');
