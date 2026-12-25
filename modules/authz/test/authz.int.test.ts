import { newId, parseTenantId, type OutboxRelay } from '@newgate/platform';
import { startModuleTestDatabase, type ModuleTestDatabase } from '@newgate/platform/testing';
import { assertRlsCoverage } from '@newgate/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AUTHZ_MIGRATIONS_DIR,
  type AuthzApi,
  createAuthzModule,
  MAX_DEPTH,
  type ObjectRef,
  RelationCycleError,
  type RelationTuple,
  type SubjectRef,
} from '../src/index.ts';

let mdb: ModuleTestDatabase;
let authz: AuthzApi;
let relay: OutboxRelay;
const A = parseTenantId(newId());
const B = parseTenantId(newId());

beforeAll(async () => {
  mdb = await startModuleTestDatabase({
    modules: [{ module: 'authz', migrationsDir: AUTHZ_MIGRATIONS_DIR }],
  });
  authz = createAuthzModule({ db: mdb.open('authz') });
  relay = mdb.openRelay('authz');
});

afterAll(async () => {
  await mdb.close();
});

const user = (): SubjectRef => ({ type: 'user', id: newId() });
const folder = (): ObjectRef => ({ type: 'folder', id: newId() });
const file = (): ObjectRef => ({ type: 'file', id: newId() });
const group = (): ObjectRef => ({ type: 'group', id: newId() });
const members = (g: ObjectRef): SubjectRef => ({ type: 'group', id: g.id, relation: 'member' });
const parent = (child: ObjectRef, of: ObjectRef): RelationTuple => ({
  object: child,
  relation: 'parent',
  subject: { type: of.type, id: of.id },
});

describe('authz', () => {
  it('direct relation grants the permission and the weaker ones', async () => {
    const alice = user();
    const d = file();
    await authz.writeRelations(A, [{ object: d, relation: 'editor', subject: alice }]);
    const can = (permission: 'viewer' | 'commenter' | 'editor' | 'owner') =>
      authz.check(A, { subject: alice, permission, object: d });
    expect([
      await can('viewer'),
      await can('commenter'),
      await can('editor'),
      await can('owner'),
    ]).toEqual([true, true, true, false]);
    expect(await authz.check(A, { subject: user(), permission: 'viewer', object: d })).toBe(false);
  });

  it('inherits through parent folders', async () => {
    const alice = user();
    const [f1, f2, d] = [folder(), folder(), file()];
    await authz.writeRelations(A, [
      parent(f2, f1),
      parent(d, f2),
      { object: f1, relation: 'viewer', subject: alice },
    ]);
    expect(await authz.check(A, { subject: alice, permission: 'viewer', object: d })).toBe(true);
    expect(await authz.check(A, { subject: alice, permission: 'editor', object: d })).toBe(false);
  });

  it('grants through group membership, including nested groups', async () => {
    const bob = user();
    const [g1, g2, d] = [group(), group(), file()];
    await authz.writeRelations(A, [
      { object: g1, relation: 'member', subject: bob },
      { object: g2, relation: 'member', subject: members(g1) },
      { object: d, relation: 'commenter', subject: members(g2) },
    ]);
    expect(await authz.check(A, { subject: bob, permission: 'commenter', object: d })).toBe(true);
    expect(await authz.check(A, { subject: members(g1), permission: 'viewer', object: d })).toBe(
      true,
    );
  });

  it('gives a subject one permission at a time on an object, and takes it back', async () => {
    const [alice, carol, d] = [user(), user(), file()];
    await authz.writeRelations(A, [{ object: d, relation: 'owner', subject: alice }]);
    const can = (permission: 'viewer' | 'editor') =>
      authz.check(A, { subject: carol, permission, object: d });
    await authz.setPermission(A, { object: d, subject: carol, permission: 'editor' });
    expect([await can('viewer'), await can('editor')]).toEqual([true, true]);
    await authz.setPermission(A, { object: d, subject: carol, permission: 'viewer' });
    expect([await can('viewer'), await can('editor')]).toEqual([true, false]);
    // Un autre tenant ne touche à rien.
    await authz.setPermission(B, { object: d, subject: carol, permission: null });
    expect(await can('viewer')).toBe(true);
    await authz.setPermission(A, { object: d, subject: carol, permission: null });
    expect(await can('viewer')).toBe(false);
    // La propriété ne se retire pas par là.
    await authz.setPermission(A, { object: d, subject: alice, permission: null });
    expect(await authz.check(A, { subject: alice, permission: 'owner', object: d })).toBe(true);
    await expect(
      authz.setPermission(A, { object: d, subject: carol, permission: 'owner' as 'editor' }),
    ).rejects.toThrow();
  });

  it('says who holds what on objects, and what a subject holds itself or by its groups', async () => {
    const [alice, carol, g, d1, d2, d3] = [user(), user(), group(), file(), file(), file()];
    await authz.writeRelations(A, [
      { object: d1, relation: 'owner', subject: alice },
      { object: g, relation: 'member', subject: carol },
      { object: d1, relation: 'viewer', subject: carol },
      { object: d1, relation: 'editor', subject: members(g) },
      { object: d2, relation: 'viewer', subject: members(g) },
      parent(d3, d2),
    ]);
    const objects = [d1, d2, d3];
    const all = await authz.listGrants(A, objects);
    expect(all).toHaveLength(4);
    expect(all).toContainEqual({ object: d1, permission: 'owner', subject: alice });
    expect(all).toContainEqual({ object: d1, permission: 'editor', subject: members(g) });
    // Directement : rien d'hérité, la plus forte permission de chaque objet.
    expect(await authz.permissionsOn(A, { subject: carol, objects })).toEqual(
      new Map([
        [d1.id, 'editor'],
        [d2.id, 'viewer'],
      ]),
    );
    expect(await authz.permissionsOn(A, { subject: user(), objects })).toEqual(new Map());
    expect(await authz.listGrants(B, objects)).toEqual([]);
    expect(await authz.permissionsOn(B, { subject: carol, objects })).toEqual(new Map());
    expect(await authz.listGrants(A, [])).toEqual([]);
  });

  it('forgets objects that no longer exist', async () => {
    const [carol, d1, d2] = [user(), file(), file()];
    await authz.writeRelations(A, [
      { object: d1, relation: 'viewer', subject: carol },
      { object: d2, relation: 'viewer', subject: carol },
    ]);
    await authz.forgetObjects(B, 'file', [d1.id]);
    await authz.forgetObjects(A, 'folder', [d1.id]);
    expect(await authz.listGrants(A, [d1, d2])).toHaveLength(2);
    await authz.forgetObjects(A, 'file', [d1.id]);
    expect((await authz.listGrants(A, [d1, d2])).map((x) => x.object)).toEqual([d2]);
    await authz.forgetObjects(A, 'file', []);
  });

  it('refuses a parent cycle', async () => {
    const [f1, f2, f3] = [folder(), folder(), folder()];
    await authz.writeRelations(A, [parent(f2, f1), parent(f3, f2)]);
    await expect(authz.writeRelations(A, [parent(f1, f3)])).rejects.toThrow(RelationCycleError);
    await expect(authz.writeRelations(A, [parent(f1, f1)])).rejects.toThrow(RelationCycleError);
    const alice = user();
    await authz.writeRelations(A, [{ object: f3, relation: 'owner', subject: alice }]);
    expect(await authz.check(A, { subject: alice, permission: 'viewer', object: f1 })).toBe(false);
  });

  it('writes nothing when one tuple of a batch is refused', async () => {
    const [f1, f2] = [folder(), folder()];
    const alice = user();
    await authz.writeRelations(A, [parent(f2, f1)]);
    await expect(
      authz.writeRelations(A, [{ object: f1, relation: 'owner', subject: alice }, parent(f1, f2)]),
    ).rejects.toThrow(RelationCycleError);
    expect(await authz.check(A, { subject: alice, permission: 'owner', object: f1 })).toBe(false);
  });

  it('terminates on a group membership cycle', async () => {
    const [g1, g2, d] = [group(), group(), file()];
    const outsider = user();
    await authz.writeRelations(A, [
      { object: g1, relation: 'member', subject: members(g2) },
      { object: g2, relation: 'member', subject: members(g1) },
      { object: d, relation: 'viewer', subject: members(g1) },
    ]);
    const started = Date.now();
    expect(await authz.check(A, { subject: outsider, permission: 'viewer', object: d })).toBe(
      false,
    );
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it(`stops at MAX_DEPTH (${String(MAX_DEPTH)} levels)`, async () => {
    const alice = user();
    const chain = Array.from({ length: MAX_DEPTH + 1 }, () => folder());
    await authz.writeRelations(A, [
      { object: chain[0] as ObjectRef, relation: 'viewer', subject: alice },
      ...chain.slice(1).map((f, i) => parent(f, chain[i] as ObjectRef)),
    ]);
    const at = (i: number) =>
      authz.check(A, { subject: alice, permission: 'viewer', object: chain[i] as ObjectRef });
    expect(await at(MAX_DEPTH - 1)).toBe(true);
    expect(await at(MAX_DEPTH)).toBe(false);
  });

  it('listObjects returns only accessible objects of the type', async () => {
    const alice = user();
    const [f1, d1, d2, d3] = [folder(), file(), file(), file()];
    await authz.writeRelations(A, [
      { object: f1, relation: 'viewer', subject: alice },
      parent(d1, f1),
      { object: d2, relation: 'editor', subject: alice },
      { object: d3, relation: 'viewer', subject: user() },
    ]);
    const viewable = await authz.listObjects(A, {
      subject: alice,
      permission: 'viewer',
      objectType: 'file',
      limit: 100,
    });
    expect(viewable.sort()).toEqual([d1.id, d2.id].sort());
    expect(
      await authz.listObjects(A, {
        subject: alice,
        permission: 'editor',
        objectType: 'file',
        limit: 100,
      }),
    ).toEqual([d2.id]);
    expect(
      await authz.listObjects(A, {
        subject: alice,
        permission: 'viewer',
        objectType: 'folder',
        limit: 100,
      }),
    ).toEqual([f1.id]);
  });

  it('listObjects keeps the most recent grants when the limit cuts', async () => {
    const alice = user();
    const given = [file(), file(), file()];
    // Le plus ancien identifiant est accordé en dernier.
    for (const object of given.toReversed()) {
      await authz.writeRelations(A, [{ object, relation: 'viewer', subject: alice }]);
    }
    expect(
      await authz.listObjects(A, {
        subject: alice,
        permission: 'viewer',
        objectType: 'file',
        limit: 2,
      }),
    ).toEqual([given[0]?.id, given[1]?.id]);
  });

  it('relations of tenant B are invisible from tenant A', async () => {
    const alice = user();
    const d = file();
    await authz.writeRelations(B, [{ object: d, relation: 'owner', subject: alice }]);
    expect(await authz.check(B, { subject: alice, permission: 'owner', object: d })).toBe(true);
    expect(await authz.check(A, { subject: alice, permission: 'viewer', object: d })).toBe(false);
    expect(
      await authz.listObjects(A, {
        subject: alice,
        permission: 'viewer',
        objectType: 'file',
        limit: 100,
      }),
    ).toEqual([]);
  });

  it('idempotent writes and deletes', async () => {
    const alice = user();
    const d = file();
    const tuple: RelationTuple = { object: d, relation: 'viewer', subject: alice };
    await authz.writeRelations(A, [tuple]);
    await authz.writeRelations(A, [tuple]);
    await authz.deleteRelations(A, [tuple]);
    expect(await authz.check(A, { subject: alice, permission: 'viewer', object: d })).toBe(false);
    await expect(authz.deleteRelations(A, [tuple])).resolves.toBeUndefined();
  });

  it('publishes authz.relations.changed', async () => {
    await relay.ack((await relay.claim(1000, 30)).map((e) => e.id));
    await authz.writeRelations(A, [{ object: file(), relation: 'viewer', subject: user() }]);
    const events = await relay.claim(10, 30);
    expect(events.map((e) => [e.type, e.tenantId, e.payload])).toEqual([
      ['authz.relations.changed', A, { count: 1 }],
    ]);
  });

  it('rejects invalid input before writing', async () => {
    await expect(
      authz.writeRelations(A, [
        { object: { type: 'folder', id: newId() }, relation: 'member', subject: user() },
      ]),
    ).rejects.toThrow();
    await expect(
      authz.listObjects(A, { subject: user(), permission: 'viewer', objectType: 'file', limit: 0 }),
    ).rejects.toThrow();
  });

  it('checkAny grants when any of the objects grants (drive ancestors, D-43)', async () => {
    const alice = user();
    const root: ObjectRef = { type: 'drive_node', id: newId() };
    const child: ObjectRef = { type: 'drive_node', id: newId() };
    await authz.writeRelations(A, [{ object: root, relation: 'owner', subject: alice }]);
    expect(
      await authz.checkAny(A, { subject: alice, permission: 'editor', objects: [child, root] }),
    ).toBe(true);
    expect(
      await authz.checkAny(A, { subject: alice, permission: 'editor', objects: [child] }),
    ).toBe(false);
    expect(
      await authz.checkAny(A, { subject: user(), permission: 'viewer', objects: [root] }),
    ).toBe(false);
  });

  it('checkAny sees nothing of another tenant', async () => {
    const alice = user();
    const root: ObjectRef = { type: 'drive_node', id: newId() };
    await authz.writeRelations(A, [{ object: root, relation: 'owner', subject: alice }]);
    expect(await authz.checkAny(B, { subject: alice, permission: 'viewer', objects: [root] })).toBe(
      false,
    );
  });

  it('checkAny accepts 1 to 64 objects', async () => {
    const q = (n: number) => ({
      subject: user(),
      permission: 'viewer' as const,
      objects: Array.from({ length: n }, (): ObjectRef => ({ type: 'drive_node', id: newId() })),
    });
    expect(await authz.checkAny(A, q(64))).toBe(false);
    await expect(authz.checkAny(A, q(0))).rejects.toThrow();
    await expect(authz.checkAny(A, q(65))).rejects.toThrow();
  });

  it('RLS covers the whole schema', async () => {
    await assertRlsCoverage(mdb.env.superuser, 'authz');
  });
});
