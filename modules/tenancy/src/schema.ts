import { jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const tenancySchema = pgSchema('tenancy');

/** Table `tenancy.tenants` (migration 0001). RLS forcée sur `tenant_id`. */
export const tenants = tenancySchema.table('tenants', {
  tenantId: uuid('tenant_id').primaryKey(),
  kind: text('kind').notNull(),
  name: text('name').notNull(),
  planId: text('plan_id').notNull(),
  entitlementOverrides: jsonb('entitlement_overrides').notNull(),
  keycloakOrgId: text('keycloak_org_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
