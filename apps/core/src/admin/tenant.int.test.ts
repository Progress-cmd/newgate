// admin create-tenant : tenant d'une organisation Keycloak, écrit sur ses membres (D-30), idempotent.
import { createTenancyModule, TENANCY_MIGRATIONS_DIR } from '@newgate/module-tenancy';
import { parseTenantId } from '@newgate/platform';
import { type ModuleTestDatabase, startModuleTestDatabase } from '@newgate/platform/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KeycloakAdmin, KeycloakUser } from './keycloak.ts';
import { ATTRIBUTE, ensureOrganizationTenant } from './tenant.ts';

let mdb: ModuleTestDatabase;

beforeAll(async () => {
  mdb = await startModuleTestDatabase({
    modules: [{ module: 'tenancy', migrationsDir: TENANCY_MIGRATIONS_DIR }],
  });
});

afterAll(async () => {
  await mdb.close();
});

/** Faux Keycloak : organisations et membres en mémoire, mises à jour comptées. */
function fakeKeycloak(orgs: Record<string, { id: string; members: KeycloakUser[] }>) {
  const updates: KeycloakUser[] = [];
  const keycloak: KeycloakAdmin = {
    findOrganization: (alias) => {
      const org = orgs[alias];
      return Promise.resolve(org === undefined ? null : { id: org.id, alias });
    },
    findUserByUsername: (username) =>
      Promise.resolve(
        Object.values(orgs)
          .flatMap((o) => o.members)
          .find((m) => m.username === username) ?? null,
      ),
    members: (orgId) =>
      Promise.resolve(Object.values(orgs).find((o) => o.id === orgId)?.members ?? []),
    updateUser: (user) => {
      updates.push(user);
      for (const org of Object.values(orgs)) {
        org.members = org.members.map((m) => (m.id === user.id ? user : m));
      }
      return Promise.resolve();
    },
  };
  return { keycloak, updates };
}

describe('admin create-tenant', () => {
  it('creates the tenant once and writes it on every member', async () => {
    const tenancy = createTenancyModule({ db: mdb.open('tenancy') });
    const { keycloak, updates } = fakeKeycloak({
      acme: {
        id: 'org-acme',
        members: [
          { id: 'u1', username: 'alice', attributes: { locale: ['fr'] } },
          { id: 'u2', username: 'bob' },
        ],
      },
    });
    const input = { org: 'acme', name: 'Acme', planId: 'business' as const };

    const first = await ensureOrganizationTenant({ tenancy, keycloak }, input);
    expect(first.created).toBe(true);
    expect(first.members).toBe(2);
    expect(updates).toHaveLength(2);
    for (const user of updates) expect(user.attributes?.[ATTRIBUTE]).toEqual([first.tenantId]);
    expect(updates[0]?.attributes?.locale).toEqual(['fr']);
    const tenant = await tenancy.getTenant(parseTenantId(first.tenantId));
    expect(tenant).toMatchObject({ name: 'Acme', planId: 'business', keycloakOrgId: 'org-acme' });

    const second = await ensureOrganizationTenant({ tenancy, keycloak }, input);
    expect(second).toEqual({ tenantId: first.tenantId, created: false, members: 2 });
    expect(updates).toHaveLength(2);
  });

  it('refuses an organization without members, or unknown', async () => {
    const tenancy = createTenancyModule({ db: mdb.open('tenancy') });
    const { keycloak } = fakeKeycloak({ empty: { id: 'org-empty', members: [] } });
    await expect(
      ensureOrganizationTenant({ tenancy, keycloak }, { org: 'empty', name: 'E', planId: 'free' }),
    ).rejects.toThrow(/sans membre/);
    await expect(
      ensureOrganizationTenant({ tenancy, keycloak }, { org: 'nope', name: 'N', planId: 'free' }),
    ).rejects.toThrow(/introuvable/);
  });
});
