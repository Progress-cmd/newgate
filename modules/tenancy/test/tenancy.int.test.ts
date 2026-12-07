import { parseTenantId, type OutboxRelay } from '@newgate/platform';
import { startModuleTestDatabase, type ModuleTestDatabase } from '@newgate/platform/testing';
import { assertRlsCoverage } from '@newgate/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTenancyModule,
  PLANS,
  TENANCY_MIGRATIONS_DIR,
  TenantNotFoundError,
  type TenancyApi,
} from '../src/index.ts';

let mdb: ModuleTestDatabase;
let tenancy: TenancyApi;
let relay: OutboxRelay;

beforeAll(async () => {
  mdb = await startModuleTestDatabase({
    modules: [{ module: 'tenancy', migrationsDir: TENANCY_MIGRATIONS_DIR }],
  });
  tenancy = createTenancyModule({ db: mdb.open('tenancy') });
  relay = mdb.openRelay('tenancy');
});

afterAll(async () => {
  await mdb.close();
});

async function drain(): Promise<{ type: string; tenantId: string; payload: unknown }[]> {
  const events = await relay.claim(100, 30);
  await relay.ack(events.map((e) => e.id));
  return events.map(({ type, tenantId, payload }) => ({ type, tenantId, payload }));
}

describe('tenancy', () => {
  it('creates a tenant and publishes tenancy.tenant.created', async () => {
    await drain();
    const t = await tenancy.createTenant({ kind: 'organization', name: 'Acme', planId: 'pro' });
    expect(t).toMatchObject({
      kind: 'organization',
      name: 'Acme',
      planId: 'pro',
      keycloakOrgId: null,
    });
    expect(typeof t.createdAt).toBe('string');
    expect(await tenancy.getTenant(parseTenantId(t.tenantId))).toEqual(t);
    expect(await drain()).toEqual([
      {
        type: 'tenancy.tenant.created',
        tenantId: t.tenantId,
        payload: { tenantId: t.tenantId, kind: 'organization', planId: 'pro' },
      },
    ]);
  });

  it('getEntitlements reflects plan changes and overrides', async () => {
    const t = await tenancy.createTenant({ kind: 'organization', name: 'Globex', planId: 'free' });
    const id = parseTenantId(t.tenantId);
    expect(await tenancy.getEntitlements(id)).toEqual(PLANS.free);
    await tenancy.changePlan(id, 'business');
    await tenancy.setEntitlementOverrides(id, { storageGb: 7 });
    expect(await tenancy.getEntitlements(id)).toEqual({ ...PLANS.business, storageGb: 7 });
    const events = (await drain()).filter((e) => e.tenantId === t.tenantId).map((e) => e.type);
    expect(events).toEqual(['tenancy.tenant.created', 'tenancy.tenant.plan_changed']);
  });

  it('a tenant cannot read another tenant', async () => {
    const a = await tenancy.createTenant({ kind: 'organization', name: 'A', planId: 'pro' });
    const b = await tenancy.createTenant({ kind: 'personal', name: 'B', planId: 'free' });
    const seen = await mdb
      .open('tenancy')
      .withTenant(parseTenantId(a.tenantId), (tx) =>
        tx.execute(sql`select tenant_id from tenancy.tenants`),
      );
    expect(seen.rows).toEqual([{ tenant_id: a.tenantId }]);
    expect((await tenancy.getTenant(parseTenantId(b.tenantId)))?.name).toBe('B');
  });

  it('rejects an unknown plan before writing', async () => {
    const t = await tenancy.createTenant({ kind: 'organization', name: 'C', planId: 'pro' });
    const id = parseTenantId(t.tenantId);
    await expect(tenancy.changePlan(id, 'gold' as never)).rejects.toThrow();
    await expect(tenancy.setEntitlementOverrides(id, { storageGb: -5 })).rejects.toThrow();
    expect(await tenancy.getEntitlements(id)).toEqual(PLANS.pro);
  });

  it('rejects an invalid tenant before writing', async () => {
    await expect(
      tenancy.createTenant({ kind: 'organization', name: '', planId: 'pro' }),
    ).rejects.toThrow();
    await expect(
      tenancy.createTenant({ kind: 'team' as never, name: 'X', planId: 'pro' }),
    ).rejects.toThrow();
  });

  it('getEntitlements of an unknown tenant throws TenantNotFoundError', async () => {
    const unknown = parseTenantId('01900000-0000-7000-8000-000000000000');
    await expect(tenancy.getEntitlements(unknown)).rejects.toThrow(TenantNotFoundError);
    expect(await tenancy.getTenant(unknown)).toBeNull();
  });

  it('RLS covers the whole schema', async () => {
    await assertRlsCoverage(mdb.env.superuser, 'tenancy');
  });
});
