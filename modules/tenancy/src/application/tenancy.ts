import {
  type ModuleDatabase,
  newId,
  parseTenantId,
  publishEvent,
  type TenantDb,
  type TenantId,
} from '@newgate/platform';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  type Entitlements,
  type PlanId,
  planIdSchema,
  type TenantKind,
  tenantKindSchema,
} from '../domain/catalog.ts';
import {
  type EntitlementOverrides,
  entitlementOverridesSchema,
  resolveEntitlements,
} from '../domain/entitlements.ts';
import { tenants } from '../schema.ts';

export const TENANCY_MODULE = 'tenancy';

export interface Tenant {
  tenantId: string;
  kind: TenantKind;
  name: string;
  planId: PlanId;
  keycloakOrgId: string | null;
  createdAt: string;
}

/** Tenant introuvable : absent, ou appartenant à un autre contexte (son existence ne fuit pas). */
export class TenantNotFoundError extends Error {
  constructor() {
    super('Tenant introuvable');
    this.name = 'TenantNotFoundError';
  }
}

export interface TenancyApi {
  createTenant(input: {
    kind: TenantKind;
    name: string;
    planId: PlanId;
    keycloakOrgId?: string;
  }): Promise<Tenant>;
  getTenant(tenantId: TenantId): Promise<Tenant | null>;
  getEntitlements(tenantId: TenantId): Promise<Entitlements>;
  changePlan(tenantId: TenantId, planId: PlanId): Promise<void>;
  setEntitlementOverrides(tenantId: TenantId, overrides: EntitlementOverrides): Promise<void>;
}

const createTenantSchema = z
  .object({
    kind: tenantKindSchema,
    name: z.string().trim().min(1).max(200),
    planId: planIdSchema,
    keycloakOrgId: z.string().min(1).max(100).optional(),
  })
  .strict();

type TenantRow = typeof tenants.$inferSelect;

function toTenant(row: TenantRow): Tenant {
  return {
    tenantId: row.tenantId,
    kind: tenantKindSchema.parse(row.kind),
    name: row.name,
    planId: planIdSchema.parse(row.planId),
    keycloakOrgId: row.keycloakOrgId,
    createdAt: row.createdAt.toISOString(),
  };
}

async function findRow(tx: TenantDb, tenantId: TenantId): Promise<TenantRow | undefined> {
  const rows = await tx.select().from(tenants).where(eq(tenants.tenantId, tenantId));
  return rows[0];
}

export function createTenancyModule(deps: { db: ModuleDatabase }): TenancyApi {
  const { db } = deps;

  async function getRow(tenantId: TenantId): Promise<TenantRow | undefined> {
    const id = parseTenantId(tenantId);
    return db.withTenant(id, (tx) => findRow(tx, id));
  }

  return {
    async createTenant(input) {
      const data = createTenantSchema.parse(input);
      const tenantId = parseTenantId(newId());
      return db.withTenant(tenantId, async (tx) => {
        const [row] = await tx
          .insert(tenants)
          .values({
            tenantId,
            kind: data.kind,
            name: data.name,
            planId: data.planId,
            entitlementOverrides: {},
            keycloakOrgId: data.keycloakOrgId ?? null,
          })
          .returning();
        if (row === undefined) throw new Error('insertion du tenant sans résultat');
        await publishEvent(tx, TENANCY_MODULE, {
          type: 'tenancy.tenant.created',
          payload: { tenantId, kind: data.kind, planId: data.planId },
        });
        return toTenant(row);
      });
    },

    async getTenant(tenantId) {
      const row = await getRow(tenantId);
      return row === undefined ? null : toTenant(row);
    },

    async getEntitlements(tenantId) {
      const row = await getRow(tenantId);
      if (row === undefined) throw new TenantNotFoundError();
      return resolveEntitlements({
        kind: tenantKindSchema.parse(row.kind),
        planId: planIdSchema.parse(row.planId),
        overrides: entitlementOverridesSchema.parse(row.entitlementOverrides),
      });
    },

    async changePlan(tenantId, planId) {
      const id = parseTenantId(tenantId);
      const plan = planIdSchema.parse(planId);
      await db.withTenant(id, async (tx) => {
        const updated = await tx
          .update(tenants)
          .set({ planId: plan })
          .where(eq(tenants.tenantId, id))
          .returning({ tenantId: tenants.tenantId });
        if (updated.length === 0) throw new TenantNotFoundError();
        await publishEvent(tx, TENANCY_MODULE, {
          type: 'tenancy.tenant.plan_changed',
          payload: { tenantId: id, planId: plan },
        });
      });
    },

    async setEntitlementOverrides(tenantId, overrides) {
      const id = parseTenantId(tenantId);
      const values = entitlementOverridesSchema.parse(overrides);
      await db.withTenant(id, async (tx) => {
        const updated = await tx
          .update(tenants)
          .set({ entitlementOverrides: values })
          .where(eq(tenants.tenantId, id))
          .returning({ tenantId: tenants.tenantId });
        if (updated.length === 0) throw new TenantNotFoundError();
      });
    },
  };
}
