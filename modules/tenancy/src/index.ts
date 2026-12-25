// API publique du module tenancy (couche 1) : tenants, offres et droits d'usage.
import { join } from 'node:path';

export {
  createTenancyModule,
  TENANCY_MODULE,
  type TenancyApi,
  type Tenant,
  TenantNotFoundError,
} from './application/tenancy.ts';
export {
  type Entitlements,
  PLAN_IDS,
  type PlanId,
  PLANS,
  TENANT_KINDS,
  type TenantKind,
} from './domain/catalog.ts';
export {
  type EntitlementOverrides,
  entitlementsSchema,
  mailboxBytes,
} from './domain/entitlements.ts';

/** Dossier des migrations SQL du module (provisioning et migration : outils et tests). */
export const TENANCY_MIGRATIONS_DIR = join(import.meta.dirname, 'migrations');
