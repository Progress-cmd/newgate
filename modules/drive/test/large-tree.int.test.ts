// Juste après un gros envoi, Postgres n'a pas encore de statistiques sur l'arbre. Une requête récursive qui filtre
// `trashed_at is null` choisit alors l'index partiel des noms, qu'il croit vide, et compare chaque élément à tous les
// autres : 3 à 6 s pour 10 000 dossiers, au lieu de 50 ms (mesuré). Ces requêtes n'ont pas ce filtre ; qu'elles le restent.
import { AUTHZ_MIGRATIONS_DIR } from '@newgate/module-authz';
import { newId, parseTenantId, type TenantDb } from '@newgate/platform';
import { type ModuleTestDatabase, startModuleTestDatabase } from '@newgate/platform/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DRIVE_MIGRATIONS_DIR } from '../src/index.ts';
import { recent, search } from '../src/infra/browse.ts';
import {
  chain,
  insertRoot,
  markTrashed,
  placeNode,
  subtreeHeight,
} from '../src/infra/repository.ts';

const FOLDERS = 20_000;
/** Le défaut croît au carré du nombre de dossiers, la requête saine non : large écart, même sur une machine chargée. */
const TIMEOUT_MS = 6_000;
const t = parseTenantId(newId());
const [root, otherRoot, top] = [newId(), newId(), newId()];
const owner = newId();

let mdb: ModuleTestDatabase;
beforeAll(async () => {
  mdb = await startModuleTestDatabase({
    modules: [
      { module: 'authz', migrationsDir: AUTHZ_MIGRATIONS_DIR },
      { module: 'drive', migrationsDir: DRIVE_MIGRATIONS_DIR },
    ],
  });
  // Sans quoi les statistiques pourraient arriver au milieu du test.
  await mdb.env.superuser.query('alter table drive.nodes set (autovacuum_enabled = false)');
  await mdb.open('drive').withTenant(t, async (tx) => {
    await insertRoot(tx, t, root, owner);
    await insertRoot(tx, t, otherRoot, newId());
    const folders = (parent: string, rows: ReturnType<typeof sql>) => sql`
      insert into drive.nodes
        (tenant_id, node_id, kind, owner_id, root_id, parent_id, name, name_key)
      select ${t}, id, 'folder', ${owner}, ${root}, ${parent}, name, name from (${rows}) as r (id, name)`;
    await tx.execute(folders(root, sql`select ${top}::uuid, 'plein'`));
    await tx.execute(
      folders(
        top,
        sql`select gen_random_uuid(), 'd' || i from generate_series(1, ${FOLDERS}::int) i`,
      ),
    );
  });
});
afterAll(async () => {
  await mdb.close();
});

const bounded = <T>(run: (tx: TenantDb) => Promise<T>): Promise<T> =>
  mdb.open('drive').withTenant(t, async (tx) => {
    await tx.execute(sql.raw(`set local statement_timeout = ${String(TIMEOUT_MS)}`));
    return run(tx);
  });

describe('a large tree without statistics', () => {
  it('is measured and moved', async () => {
    expect(await bounded((tx) => subtreeHeight(tx, top))).toBe(2);
    const move = (to: string) =>
      bounded(async (tx) => {
        const [parent] = await chain(tx, to);
        if (parent === undefined) throw new Error('racine absente');
        return placeNode(tx, top, { parent, name: 'plein', nameKey: 'plein' });
      });
    expect((await move(otherRoot)).rootId).toBe(otherRoot);
    expect((await move(root)).rootId).toBe(root);
  });

  it('is searched by the person it is shared with, and from one of its folders (D-130)', async () => {
    const page = { after: null, limit: 5 };
    const words = { words: ['d1'] };
    const bob = newId();
    const scopes = [{ rootId: otherRoot, sharedIds: [top] }, { within: top }];
    for (const scope of scopes) {
      expect(await bounded((tx) => search(tx, bob, scope, words, page))).toHaveLength(5);
      expect(await bounded((tx) => search(tx, bob, scope, { words: ['zz'] }, page))).toEqual([]);
    }
  });

  it('is read once by its owner, whose rights name their own root (D-130)', async () => {
    const page = { after: null, limit: 5 };
    const sharedIds = [root, top];
    const asked = await bounded(async (tx) => {
      const execute = vi.spyOn(tx, 'execute');
      const found = await search(tx, owner, { rootId: root, sharedIds }, { words: ['d1'] }, page);
      expect(found).toHaveLength(5);
      return JSON.stringify(execute.mock.calls);
    });
    // La descente dossier par dossier ne sert qu'à ce que d'autres partagent : 0,5 s de plus pour 100 000 dossiers.
    expect(asked).toContain('strpos');
    expect(asked).not.toContain('recursive down');
  });

  it('is hidden once in the trash', async () => {
    const page = { after: null, limit: 5 };
    expect(
      await bounded((tx) =>
        search(tx, owner, { rootId: root, sharedIds: [] }, { words: ['d1'] }, page),
      ),
    ).toHaveLength(5);
    await bounded((tx) => markTrashed(tx, top, newId()));
    expect(
      await bounded((tx) =>
        search(tx, owner, { rootId: root, sharedIds: [] }, { words: ['d1'] }, page),
      ),
    ).toEqual([]);
    const shared = { rootId: null, sharedIds: [top] };
    expect(await bounded((tx) => search(tx, newId(), shared, { words: ['d1'] }, page))).toEqual([]);
    expect(await bounded((tx) => recent(tx, root, 5))).toEqual([]);
  });
});
