// API publique du module authz (couche 3) : modèle de droits unique, pour toutes les applis.
import { join } from 'node:path';

export {
  AUTHZ_MODULE,
  type AuthzApi,
  createAuthzModule,
  type Grant,
  RelationCycleError,
  type SharedPermission,
} from './application/authz.ts';
export {
  impliedBy,
  MAX_DEPTH,
  type ObjectRef,
  type Permission,
  PERMISSIONS,
  type Relation,
  type RelationTuple,
  type SubjectRef,
} from './domain/model.ts';

/** Dossier des migrations SQL du module (provisioning et migration : outils et tests). */
export const AUTHZ_MIGRATIONS_DIR = join(import.meta.dirname, 'migrations');
