import { createTenancyModule, TENANCY_MIGRATIONS_DIR } from '@newgate/module-tenancy';
import { newId, parseTenantId, type OutboxRelay, type TenantId } from '@newgate/platform';
import { startModuleTestDatabase, type ModuleTestDatabase } from '@newgate/platform/testing';
import { assertRlsCoverage } from '@newgate/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createIdentityModule,
  DuplicateGroupError,
  DuplicateUserError,
  IDENTITY_MIGRATIONS_DIR,
  type IdentityApi,
  MemberLimitReachedError,
} from '../src/index.ts';

let mdb: ModuleTestDatabase;
let identity: IdentityApi;
let tenancy: ReturnType<typeof createTenancyModule>;
let relay: OutboxRelay;
let A: TenantId;
let B: TenantId;
let P: TenantId;

beforeAll(async () => {
  mdb = await startModuleTestDatabase({
    modules: [
      { module: 'tenancy', migrationsDir: TENANCY_MIGRATIONS_DIR },
      { module: 'identity', migrationsDir: IDENTITY_MIGRATIONS_DIR },
    ],
  });
  tenancy = createTenancyModule({ db: mdb.open('tenancy') });
  identity = createIdentityModule({ db: mdb.open('identity'), tenancy });
  relay = mdb.openRelay('identity');
  const create = async (kind: 'personal' | 'organization', planId: 'free' | 'pro') =>
    parseTenantId((await tenancy.createTenant({ kind, name: kind, planId })).tenantId);
  A = await create('organization', 'pro');
  B = await create('organization', 'pro');
  P = await create('personal', 'free');
});

afterAll(async () => {
  await mdb.close();
});

const user = (email: string) => ({ keycloakSub: newId(), email, displayName: 'Test' });

describe('identity', () => {
  it('creates a user and publishes identity.user.created without personal data', async () => {
    await relay.ack((await relay.claim(100, 30)).map((e) => e.id));
    const u = await identity.createUser(A, user('alice@acme.test'));
    expect(u).toMatchObject({ tenantId: A, email: 'alice@acme.test', status: 'active' });
    const events = await relay.claim(100, 30);
    expect(events.map((e) => [e.type, e.tenantId, e.payload])).toEqual([
      ['identity.user.created', A, { userId: u.userId }],
    ]);
    await relay.ack(events.map((e) => e.id));
  });

  it('enforces maxMembers from tenancy', async () => {
    await identity.createUser(P, user('solo@perso.test'));
    await expect(identity.createUser(P, user('second@perso.test'))).rejects.toThrow(
      MemberLimitReachedError,
    );
    expect((await identity.listUsers(P, { limit: 10 })).items).toHaveLength(1);
  });

  it('finds active members and groups by name or address, without case or accents', async () => {
    const t = parseTenantId(
      (await tenancy.createTenant({ kind: 'organization', name: 'noms', planId: 'pro' })).tenantId,
    );
    const add = (email: string, displayName: string) =>
      identity.createUser(t, { keycloakSub: newId(), email, displayName });
    const zoe = await add('z.durand@acme.test', 'Zoé Durand');
    const eli = await add('eli@acme.test', 'Élie Martin');
    const gone = await add('zoe@acme.test', 'Zoe Partie');
    await identity.setUserStatus(t, gone.userId, 'disabled');
    const group = await identity.createGroup(t, { name: 'Équipe zoologie' });
    const find = async (q: string) =>
      (await identity.searchDirectory(t, { q, limit: 10 })).map((e) => [e.type, e.id]);
    expect(await find('zoe')).toEqual([['user', zoe.userId]]);
    expect(await find('ÉLIE mart')).toEqual([['user', eli.userId]]);
    expect(await find('acme.test')).toHaveLength(2);
    expect(await find('zo')).toEqual([
      ['group', group.groupId],
      ['user', zoe.userId],
    ]);
    // Les groupes ne prennent pas la place des personnes.
    expect(
      (await identity.searchDirectory(t, { q: 'zo', limit: 1, type: 'user' })).map((e) => e.id),
    ).toEqual([zoe.userId]);
    expect(await find('')).toHaveLength(3);
    expect(await find('100%_')).toEqual([]);
    expect(await identity.searchDirectory(t, { q: '', limit: 1 })).toHaveLength(1);
    expect(await identity.searchDirectory(A, { q: 'zoologie', limit: 10 })).toEqual([]);
    // Un compte désactivé garde son nom là où il a laissé une trace.
    const ids = [gone.userId, zoe.userId, newId()];
    expect((await identity.getUsers(t, ids)).map((u) => u.userId).sort()).toEqual(
      [gone.userId, zoe.userId].sort(),
    );
    expect(await identity.getUsers(A, ids)).toEqual([]);
    expect(await identity.getUsers(t, [])).toEqual([]);
  });

  it('email is unique per tenant, case-insensitive', async () => {
    await identity.createUser(A, user('bob@acme.test'));
    await expect(identity.createUser(A, user('Bob@Acme.test'))).rejects.toThrow(DuplicateUserError);
  });

  it('the same email may exist in two tenants', async () => {
    await identity.createUser(A, user('shared@example.test'));
    await expect(identity.createUser(B, user('shared@example.test'))).resolves.toMatchObject({
      tenantId: B,
    });
  });

  it('a user of tenant B is not found from tenant A', async () => {
    const b = await identity.createUser(B, user('only-b@globex.test'));
    expect(await identity.getUser(B, b.userId)).toEqual(b);
    expect(await identity.getUser(A, b.userId)).toBeNull();
    expect(await identity.getUserBySub(B, b.keycloakSub)).toEqual(b);
    expect(await identity.getUserBySub(A, b.keycloakSub)).toBeNull();
  });

  it('lists users with a cursor', async () => {
    const T = B;
    const before = (await identity.listUsers(T, { limit: 100 })).items.length;
    for (let i = 0; i < 5; i++) await identity.createUser(T, user(`page${String(i)}@globex.test`));
    const seen: string[] = [];
    let after: string | undefined;
    let pages = 0;
    do {
      const page = await identity.listUsers(T, { limit: 2, ...(after ? { after } : {}) });
      seen.push(...page.items.map((u) => u.userId));
      after = page.next ?? undefined;
      pages++;
    } while (after !== undefined);
    expect(new Set(seen).size).toBe(before + 5);
    expect(seen).toEqual([...seen].sort());
    expect(pages).toBe(Math.ceil((before + 5) / 2));
  });

  it('rejects invalid input before writing', async () => {
    await expect(identity.createUser(A, user('not-an-email'))).rejects.toThrow();
    await expect(identity.listUsers(A, { limit: 0 })).rejects.toThrow();
    await expect(identity.listUsers(A, { limit: 101 })).rejects.toThrow();
  });

  it('creates groups, unique per tenant', async () => {
    const g = await identity.createGroup(A, { name: 'Compta' });
    expect(g).toMatchObject({ tenantId: A, name: 'Compta' });
    await expect(identity.createGroup(A, { name: 'compta' })).rejects.toThrow(DuplicateGroupError);
    await identity.createGroup(B, { name: 'Compta' });
    expect((await identity.listGroups(A)).map((x) => x.name)).toEqual(['Compta']);
  });

  it('disables and enables a user, with one event per change and no personal data', async () => {
    const u = await identity.createUser(A, user('cut@acme.test'));
    await relay.ack((await relay.claim(100, 30)).map((e) => e.id));
    expect(await identity.setUserStatus(A, u.userId, 'disabled')).toMatchObject({
      userId: u.userId,
      status: 'disabled',
    });
    // Relancer la commande ne change rien et n'annonce rien.
    expect(await identity.setUserStatus(A, u.userId, 'disabled')).toMatchObject({
      status: 'disabled',
    });
    expect((await identity.getUser(A, u.userId))?.status).toBe('disabled');
    await identity.setUserStatus(A, u.userId, 'active');
    expect((await identity.getUser(A, u.userId))?.status).toBe('active');
    const events = await relay.claim(100, 30);
    expect(events.map((e) => [e.type, e.tenantId, e.payload])).toEqual([
      ['identity.user.disabled', A, { userId: u.userId }],
      ['identity.user.enabled', A, { userId: u.userId }],
    ]);
    await relay.ack(events.map((e) => e.id));
  });

  it('never changes a user of another tenant', async () => {
    const u = await identity.createUser(A, user('other-tenant@acme.test'));
    expect(await identity.setUserStatus(B, u.userId, 'disabled')).toBeNull();
    expect(await identity.setUserStatus(A, newId(), 'disabled')).toBeNull();
    expect((await identity.getUser(A, u.userId))?.status).toBe('active');
  });

  it('does not enable a user beyond maxMembers', async () => {
    const tenantId = parseTenantId(
      (await tenancy.createTenant({ kind: 'personal', name: 'plein', planId: 'free' })).tenantId,
    );
    const first = await identity.createUser(tenantId, user('first@perso.test'));
    await identity.setUserStatus(tenantId, first.userId, 'disabled');
    // Un compte coupé ne compte plus : sa place peut être prise.
    await identity.createUser(tenantId, user('second@perso.test'));
    await expect(identity.setUserStatus(tenantId, first.userId, 'active')).rejects.toThrow(
      MemberLimitReachedError,
    );
    expect((await identity.getUser(tenantId, first.userId))?.status).toBe('disabled');
  });

  it('RLS covers the whole schema', async () => {
    await assertRlsCoverage(mdb.env.superuser, 'identity');
  });
});

describe('identity.ensureUser', () => {
  it('ensureUser creates the user once', async () => {
    await relay.ack((await relay.claim(100, 30)).map((e) => e.id));
    const input = user('once@acme.test');
    const first = await identity.ensureUser(A, input);
    const second = await identity.ensureUser(A, input);
    expect(second.userId).toBe(first.userId);
    const events = await relay.claim(100, 30);
    expect(events.map((e) => e.type)).toEqual(['identity.user.created']);
    await relay.ack(events.map((e) => e.id));
  });

  it('ensureUser is safe under concurrency', async () => {
    const input = user('race@acme.test');
    const results = await Promise.all(
      Array.from({ length: 5 }, () => identity.ensureUser(A, input)),
    );
    expect(new Set(results.map((u) => u.userId)).size).toBe(1);
    const found = await identity.getUserBySub(A, input.keycloakSub);
    expect(found?.userId).toBe(results[0]?.userId);
  });

  it('ensureUser refuses a sub bound to another tenant', async () => {
    const input = user('moved@acme.test');
    await identity.ensureUser(A, input);
    await expect(identity.ensureUser(B, input)).rejects.toThrow(DuplicateUserError);
    expect(await identity.getUserBySub(B, input.keycloakSub)).toBeNull();
  });

  it('ensureUser enforces maxMembers', async () => {
    const solo = parseTenantId(
      (await tenancy.createTenant({ kind: 'personal', name: 'solo', planId: 'free' })).tenantId,
    );
    await identity.ensureUser(solo, user('one@perso.test'));
    await expect(identity.ensureUser(solo, user('two@perso.test'))).rejects.toThrow(
      MemberLimitReachedError,
    );
  });

  it('ensureUser is safe under concurrency on a personal tenant', async () => {
    const solo = parseTenantId(
      (await tenancy.createTenant({ kind: 'personal', name: 'race', planId: 'free' })).tenantId,
    );
    const input = user('owner@perso.test');
    const results = await Promise.all(
      Array.from({ length: 5 }, () => identity.ensureUser(solo, input)),
    );
    expect(new Set(results.map((u) => u.userId)).size).toBe(1);
  });

  it.each(['a&b@acme.test', 'x=y@acme.test', 'user@exämple.test'])(
    'accepts the address %s, as Keycloak does',
    async (email) => {
      await expect(identity.ensureUser(A, user(email))).resolves.toMatchObject({ email });
    },
  );
});
