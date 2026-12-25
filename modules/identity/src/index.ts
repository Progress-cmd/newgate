// API publique du module identity (couche 2) : utilisateurs liés à Keycloak et groupes.
import { join } from 'node:path';

export {
  createIdentityModule,
  type DirectoryEntry,
  DuplicateGroupError,
  DuplicateUserError,
  type Group,
  IDENTITY_MODULE,
  type IdentityApi,
  MemberLimitReachedError,
  type User,
} from './application/identity.ts';
export { registerIdentityRoutes, resolveAccount } from './http/routes.ts';

/** Dossier des migrations SQL du module (provisioning et migration : outils et tests). */
export const IDENTITY_MIGRATIONS_DIR = join(import.meta.dirname, 'migrations');
