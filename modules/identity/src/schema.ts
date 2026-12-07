import { pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const identitySchema = pgSchema('identity');

/** Table `identity.users` (migration 0001). RLS forcée sur `tenant_id`. */
export const users = identitySchema.table('users', {
  userId: uuid('user_id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  keycloakSub: text('keycloak_sub').notNull(),
  email: text('email').notNull(),
  displayName: text('display_name').notNull(),
  status: text('status').notNull().default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Table `identity.groups` (migration 0001). RLS forcée sur `tenant_id`. */
export const groups = identitySchema.table('groups', {
  groupId: uuid('group_id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
