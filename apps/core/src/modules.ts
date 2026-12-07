// Assemblage des modules du socle : un pool par module (D-26), API des couches inférieures injectées.
import { type AuthzApi, createAuthzModule } from '@newgate/module-authz';
import {
  createIdentityModule,
  type IdentityApi,
  registerIdentityRoutes,
} from '@newgate/module-identity';
import { createTenancyModule, type TenancyApi } from '@newgate/module-tenancy';
import type { ModuleDatabase } from '@newgate/platform';
import type { AnyFastifyInstance } from '@newgate/platform/http';

/** Modules que core sait monter, dans l'ordre des couches. */
export const CORE_MODULE_NAMES: readonly string[] = ['tenancy', 'identity', 'authz'];

/** Dépendances entre modules d'un même processus (API injectée, pas d'appel réseau). */
export const MODULE_REQUIREMENTS: Readonly<Record<string, readonly string[]>> = {
  identity: ['tenancy'],
};

export interface CoreModules {
  tenancy?: TenancyApi;
  identity?: IdentityApi;
  authz?: AuthzApi;
  /** Bases ouvertes, à fermer à l'arrêt et à sonder pour /health/ready. */
  databases: readonly ModuleDatabase[];
}

export function composeModules(
  enabled: readonly string[],
  openDatabase: (module: string) => ModuleDatabase,
): CoreModules {
  const databases: ModuleDatabase[] = [];
  const open = (module: string): ModuleDatabase => {
    const db = openDatabase(module);
    databases.push(db);
    return db;
  };
  const modules: CoreModules = { databases };
  if (enabled.includes('tenancy')) modules.tenancy = createTenancyModule({ db: open('tenancy') });
  if (enabled.includes('identity')) {
    if (modules.tenancy === undefined) throw new Error('identity requiert tenancy');
    modules.identity = createIdentityModule({ db: open('identity'), tenancy: modules.tenancy });
  }
  if (enabled.includes('authz')) modules.authz = createAuthzModule({ db: open('authz') });
  return modules;
}

/** Monte les routes HTTP des modules activés (dans le contexte authentifié /api/v1). */
export function registerModuleRoutes(api: AnyFastifyInstance, modules: CoreModules): void {
  if (modules.identity !== undefined && modules.tenancy !== undefined) {
    registerIdentityRoutes(api, { identity: modules.identity, tenancy: modules.tenancy });
  }
}
