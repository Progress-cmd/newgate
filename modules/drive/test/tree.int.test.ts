import { AUTHZ_MIGRATIONS_DIR, type AuthzApi, createAuthzModule } from '@newgate/module-authz';
import { PLANS } from '@newgate/module-tenancy';
import { DatabaseQueryError, newId, parseTenantId, type TenantId } from '@newgate/platform';
import { startModuleTestDatabase, type ModuleTestDatabase } from '@newgate/platform/testing';
import { assertRlsCoverage } from '@newgate/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDriveModule,
  InvalidNameError,
  DepthLimitError,
  DRIVE_MIGRATIONS_DIR,
  type DriveActor,
  type DriveApi,
  MoveCycleError,
  NameTakenError,
  NotFoundError,
} from '../src/index.ts';

let mdb: ModuleTestDatabase;
let authz: AuthzApi;
let drive: DriveApi;
const A = parseTenantId(newId());
const B = parseTenantId(newId());
const alice: DriveActor = { userId: newId() };
const carol: DriveActor = { userId: newId() };
const bob: DriveActor = { userId: newId() };

beforeAll(async () => {
  mdb = await startModuleTestDatabase({
    modules: [
      { module: 'authz', migrationsDir: AUTHZ_MIGRATIONS_DIR },
      { module: 'drive', migrationsDir: DRIVE_MIGRATIONS_DIR },
    ],
  });
  authz = createAuthzModule({ db: mdb.open('authz') });
  const unused = () => Promise.reject(new Error('stockage inutilisé par ces tests'));
  drive = createDriveModule({
    db: mdb.open('drive'),
    authz,
    tenancy: { getEntitlements: () => Promise.resolve(PLANS.free) },
    identity: {
      isActive: () => Promise.resolve(true),
      hasGroup: () => Promise.resolve(false),
    },
    storage: { put: unused, get: unused, delete: unused, abortUploads: unused },
    maxUploadBytes: 2 ** 30,
  });
});

afterAll(async () => {
  await mdb.close();
});

/** Un dossier neuf sous la racine d'Alice, pour isoler chaque test. */
async function sandbox(): Promise<string> {
  const root = await drive.getRoot(A, alice);
  return (await drive.createFolder(A, alice, root.nodeId, `bac-${newId()}`)).nodeId;
}

/** Insère un fichier directement (les téléversements arrivent en tâche 3). */
async function insertFile(tenant: TenantId, parentId: string, name: string): Promise<string> {
  const blobId = newId();
  const nodeId = newId();
  await mdb.open('drive').withTenant(tenant, async (tx) => {
    await tx.execute(sql`
      insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256)
      values (${tenant}, ${blobId}, 3, decode(repeat('00', 32), 'hex'))`);
    await tx.execute(sql`
      insert into drive.nodes
        (tenant_id, node_id, kind, owner_id, root_id, parent_id, name, name_key, blob_id, size_bytes)
      select ${tenant}, ${nodeId}, 'file', owner_id, root_id, node_id, ${name}, lower(${name}),
             ${blobId}, 3
        from drive.nodes where node_id = ${parentId}`);
  });
  return nodeId;
}

const names = async (actor: DriveActor, parentId: string) =>
  (await drive.listChildren(A, actor, parentId, { limit: 200 })).items.map((n) => n.name);

describe('drive tree', () => {
  it('forces RLS on every table of the drive schema', async () => {
    await assertRlsCoverage(mdb.env.superuser, 'drive');
  });

  it('creates the root and its owner relation once, even concurrently', async () => {
    const dave: DriveActor = { userId: newId() };
    const roots = await Promise.all(Array.from({ length: 5 }, () => drive.getRoot(A, dave)));
    expect(new Set(roots.map((r) => r.nodeId)).size).toBe(1);
    expect(roots[0]).toMatchObject({ kind: 'root', parentId: null });
    const { rows } = await mdb.env.superuser.query(
      `select count(*)::int as n from drive.nodes where owner_id = $1 and kind = 'root'`,
      [dave.userId],
    );
    expect(rows[0]).toEqual({ n: 1 });
    const owner = await authz.check(A, {
      subject: { type: 'user', id: dave.userId },
      permission: 'owner',
      object: { type: 'drive_node', id: roots[0]?.nodeId ?? '' },
    });
    expect(owner).toBe(true);
  });

  it('hides a node of Alice from Bob (other tenant) and Carol (same tenant)', async () => {
    const box = await sandbox();
    const folder = await drive.createFolder(A, alice, box, 'Privé');
    expect((await drive.getNode(A, alice, folder.nodeId)).name).toBe('Privé');
    await expect(drive.getNode(B, bob, folder.nodeId)).rejects.toThrow(NotFoundError);
    await expect(drive.getNode(A, carol, folder.nodeId)).rejects.toThrow(NotFoundError);
    await expect(drive.listChildren(A, carol, box, { limit: 10 })).rejects.toThrow(NotFoundError);
    await expect(drive.createFolder(A, carol, box, 'Intrus')).rejects.toThrow(NotFoundError);
    await expect(drive.updateNode(A, carol, folder.nodeId, { name: 'X' })).rejects.toThrow(
      NotFoundError,
    );
    await expect(drive.trash(A, carol, folder.nodeId)).rejects.toThrow(NotFoundError);
    await expect(drive.restore(A, carol, folder.nodeId)).rejects.toThrow(NotFoundError);
    await expect(drive.getNode(A, alice, 'pas-un-uuid')).rejects.toThrow(NotFoundError);
    // Carol ne peut pas non plus déplacer son propre dossier dans celui d'Alice.
    const carolRoot = await drive.getRoot(A, carol);
    const own = await drive.createFolder(A, carol, carolRoot.nodeId, 'À moi');
    await expect(drive.updateNode(A, carol, own.nodeId, { parentId: box })).rejects.toThrow(
      NotFoundError,
    );
  });

  it('refuses a duplicate name, ignoring case and normalization, unless the other is in the trash', async () => {
    const box = await sandbox();
    const first = await drive.createFolder(A, alice, box, 'École');
    await expect(drive.createFolder(A, alice, box, 'école')).rejects.toThrow(NameTakenError);
    await expect(drive.createFolder(A, alice, box, 'École')).rejects.toThrow(NameTakenError);
    await drive.trash(A, alice, first.nodeId);
    await expect(drive.createFolder(A, alice, box, 'ÉCOLE')).resolves.toMatchObject({
      name: 'ÉCOLE',
    });
  });

  it('stores names in NFC', async () => {
    const box = await sandbox();
    const folder = await drive.createFolder(A, alice, box, 'Résumé');
    expect(folder.name).toBe('Résumé');
  });

  it('renames and moves, refusing a taken name in the target', async () => {
    const box = await sandbox();
    const a = await drive.createFolder(A, alice, box, 'A');
    const b = await drive.createFolder(A, alice, box, 'B');
    await drive.createFolder(A, alice, b.nodeId, 'C');
    const c2 = await drive.createFolder(A, alice, box, 'C');
    await expect(drive.updateNode(A, alice, c2.nodeId, { parentId: b.nodeId })).rejects.toThrow(
      NameTakenError,
    );
    await expect(drive.updateNode(A, alice, a.nodeId, { name: 'b' })).rejects.toThrow(
      NameTakenError,
    );
    const moved = await drive.updateNode(A, alice, a.nodeId, { name: 'A2', parentId: b.nodeId });
    expect(moved).toMatchObject({ name: 'A2', parentId: b.nodeId });
    expect((await drive.getNode(A, alice, a.nodeId)).path.map((p) => p.nodeId).slice(-2)).toEqual([
      box,
      b.nodeId,
    ]);
  });

  it('lets only one of two crossed concurrent moves succeed', async () => {
    const box = await sandbox();
    const x = await drive.createFolder(A, alice, box, 'X');
    const y = await drive.createFolder(A, alice, box, 'Y');
    const results = await Promise.allSettled([
      drive.updateNode(A, alice, x.nodeId, { parentId: y.nodeId }),
      drive.updateNode(A, alice, y.nodeId, { parentId: x.nodeId }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((r) => r.status === 'rejected');
    expect(failed?.status === 'rejected' && failed.reason).toBeInstanceOf(MoveCycleError);
    // Les deux restent atteignables depuis la racine : aucun cycle.
    await expect(drive.getNode(A, alice, x.nodeId)).resolves.toBeDefined();
    await expect(drive.getNode(A, alice, y.nodeId)).resolves.toBeDefined();
  });

  it('refuses moving a folder into itself or one of its descendants', async () => {
    const box = await sandbox();
    const x = await drive.createFolder(A, alice, box, 'X');
    const z = await drive.createFolder(A, alice, x.nodeId, 'Z');
    await expect(drive.updateNode(A, alice, x.nodeId, { parentId: z.nodeId })).rejects.toThrow(
      MoveCycleError,
    );
    await expect(drive.updateNode(A, alice, x.nodeId, { parentId: x.nodeId })).rejects.toThrow(
      MoveCycleError,
    );
  });

  it('limits the depth to 64 levels, root included', async () => {
    const root = await drive.getRoot(A, alice);
    // La racine est au niveau 1 : 63 dossiers mènent au niveau 64.
    const deep = Array.from({ length: 63 }, (_, i) => `n${String(i)}`).join('/');
    const created = await drive.ensureFolders(A, alice, root.nodeId, [deep]);
    const last = created[deep] ?? '';
    expect((await drive.getNode(A, alice, last)).path).toHaveLength(63);
    await expect(drive.createFolder(A, alice, last, 'trop')).rejects.toThrow(DepthLimitError);
    await expect(drive.ensureFolders(A, alice, last, ['a'])).rejects.toThrow(DepthLimitError);
    // Un sous-arbre de hauteur 2 ne peut pas descendre sous le niveau 63.
    const box = await sandbox();
    const tall = await drive.createFolder(A, alice, box, 'haut');
    await drive.createFolder(A, alice, tall.nodeId, 'bas');
    const parentOfLast = (await drive.getNode(A, alice, last)).parentId ?? '';
    await expect(
      drive.updateNode(A, alice, tall.nodeId, { parentId: parentOfLast }),
    ).rejects.toThrow(DepthLimitError);
  });

  it('hides the descendants of a trashed folder and restores them with it', async () => {
    const box = await sandbox();
    const d = await drive.createFolder(A, alice, box, 'D');
    const e = await drive.createFolder(A, alice, d.nodeId, 'E');
    await drive.trash(A, alice, d.nodeId);
    expect(await names(alice, box)).toEqual([]);
    await expect(drive.getNode(A, alice, e.nodeId)).rejects.toThrow(NotFoundError);
    await expect(drive.createFolder(A, alice, e.nodeId, 'F')).rejects.toThrow(NotFoundError);
    const trash = (await drive.listTrash(A, alice, { limit: 200 })).items.map((n) => n.nodeId);
    expect(trash).toContain(d.nodeId);
    expect(trash).not.toContain(e.nodeId);
    const restored = await drive.restore(A, alice, d.nodeId);
    expect(restored).toMatchObject({ parentId: box, name: 'D', trashedAt: null });
    expect((await drive.getNode(A, alice, e.nodeId)).parentId).toBe(d.nodeId);
  });

  it('restores to the root when the original parent is gone', async () => {
    const box = await sandbox();
    const p = await drive.createFolder(A, alice, box, 'P');
    const q = await drive.createFolder(A, alice, p.nodeId, 'Q');
    await drive.trash(A, alice, q.nodeId);
    await drive.trash(A, alice, p.nodeId);
    const root = await drive.getRoot(A, alice);
    expect((await drive.restore(A, alice, q.nodeId)).parentId).toBe(root.nodeId);
  });

  it('renames a restored item whose name is taken', async () => {
    const box = await sandbox();
    const docs = await drive.createFolder(A, alice, box, 'Docs');
    await drive.trash(A, alice, docs.nodeId);
    await drive.createFolder(A, alice, box, 'Docs');
    expect((await drive.restore(A, alice, docs.nodeId)).name).toBe('Docs (2)');
    const file = await insertFile(A, box, 'rapport.pdf');
    await drive.trash(A, alice, file);
    await drive.createFolder(A, alice, box, 'Rapport.pdf');
    expect((await drive.restore(A, alice, file)).name).toBe('rapport (2).pdf');
  });

  it('ensureFolders is idempotent and refuses a path through a file', async () => {
    const box = await sandbox();
    const paths = ['Photos', 'Photos/2024', 'Photos/2024/Été', 'Vide'];
    const first = await drive.ensureFolders(A, alice, box, paths);
    const second = await drive.ensureFolders(A, alice, box, paths);
    expect(second).toEqual(first);
    expect(Object.keys(first)).toEqual(paths);
    expect((await drive.getNode(A, alice, first['Photos/2024/Été'] ?? '')).name).toBe('Été');
    await insertFile(A, box, 'notes.txt');
    await expect(drive.ensureFolders(A, alice, box, ['notes.txt/sous'])).rejects.toThrow(
      NameTakenError,
    );
  });

  it('lists folders first, by name, page by page', async () => {
    const box = await sandbox();
    await insertFile(A, box, 'a.txt');
    for (const n of ['b', 'C', 'a']) await drive.createFolder(A, alice, box, n);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await drive.listChildren(A, alice, box, {
        limit: 2,
        ...(cursor === undefined ? {} : { cursor }),
      });
      seen.push(...page.items.map((n) => n.name));
      cursor = page.next ?? undefined;
    } while (cursor !== undefined);
    expect(seen).toEqual(['a', 'b', 'C', 'a.txt']);
  });

  it('returns the path from the root', async () => {
    const box = await sandbox();
    const ids = await drive.ensureFolders(A, alice, box, ['x/y']);
    const node = await drive.getNode(A, alice, ids['x/y'] ?? '');
    const root = await drive.getRoot(A, alice);
    expect(node.path.map((p) => p.nodeId)).toEqual([root.nodeId, box, ids['x/y'] && node.parentId]);
  });

  it('a composite foreign key refuses a parent from another tenant', async () => {
    const box = await sandbox();
    const insert = mdb.open('drive').withTenant(B, (tx) =>
      tx.execute(sql`
        insert into drive.nodes (tenant_id, node_id, kind, owner_id, root_id, parent_id, name, name_key)
        values (${B}, ${newId()}, 'folder', ${bob.userId}, ${box}, ${box}, 'intrus', 'intrus')`),
    );
    await expect(insert).rejects.toSatisfy(
      (e) => e instanceof DatabaseQueryError && e.sqlState === '23503',
    );
  });

  it('refuses a move into a folder of another user of the tenant, both ways', async () => {
    const box = await sandbox();
    const mine = await drive.createFolder(A, alice, box, 'à déplacer');
    const carolRoot = await drive.getRoot(A, carol);
    const theirs = await drive.createFolder(A, carol, carolRoot.nodeId, `cible-${newId()}`);
    await expect(
      drive.updateNode(A, alice, mine.nodeId, { parentId: theirs.nodeId }),
    ).rejects.toThrow(NotFoundError);
    await expect(drive.listChildren(A, carol, theirs.nodeId, { limit: 10 })).resolves.toMatchObject(
      { items: [] },
    );
    expect((await drive.getNode(A, alice, mine.nodeId)).parentId).toBe(box);
  });

  it('repairs a missing owner relation of a root, for its owner only', async () => {
    const erin: DriveActor = { userId: newId() };
    const root = await drive.getRoot(A, erin);
    const tuple = {
      object: { type: 'drive_node', id: root.nodeId },
      relation: 'owner' as const,
      subject: { type: 'user', id: erin.userId },
    };
    await authz.deleteRelations(A, [tuple]);
    await expect(drive.getNode(A, erin, root.nodeId)).rejects.toThrow(NotFoundError);
    expect((await drive.getRoot(A, erin)).nodeId).toBe(root.nodeId);
    await expect(drive.getNode(A, erin, root.nodeId)).resolves.toMatchObject({ kind: 'root' });
    await expect(drive.getNode(A, carol, root.nodeId)).rejects.toThrow(NotFoundError);
  });

  it('refuses dot segments in ensureFolders', async () => {
    const box = await sandbox();
    await expect(drive.ensureFolders(A, alice, box, ['a/../b'])).rejects.toThrow(InvalidNameError);
    await expect(drive.ensureFolders(A, alice, box, ['a//b'])).rejects.toThrow(InvalidNameError);
  });

  it('answers 404, not a crash, on a chain longer than 64 nodes', async () => {
    // Chaîne corrompue insérée en contournant l'application (superutilisateur).
    const box = await sandbox();
    const { rows } = await mdb.env.superuser.query<{ id: string }>(
      `with recursive chain(i, id, parent) as (
         select 1, gen_random_uuid(), $1::uuid
         union all
         select i + 1, gen_random_uuid(), id from chain where i < 70
       ), ins as (
         insert into drive.nodes (tenant_id, node_id, kind, owner_id, root_id, parent_id, name, name_key)
         select $2::uuid, id, 'folder', $3::uuid, (select root_id from drive.nodes where node_id = $1),
                parent, 'n' || i, 'n' || i
           from chain order by i
         returning node_id
       )
       select id::text from chain where i = 70`,
      [box, A, alice.userId],
    );
    await expect(drive.getNode(A, alice, rows[0]?.id ?? '')).rejects.toThrow(NotFoundError);
  });

  it('keeps the tree out of authz: no parent relation on drive_node', async () => {
    const { rows } = await mdb.env.superuser.query(
      `select count(*)::int as n from authz.relations
        where relation = 'parent' and (object_type = 'drive_node' or subject_type = 'drive_node')`,
    );
    expect(rows[0]).toEqual({ n: 0 });
  });

  // Sans index, chaque suppression vérifie la clé étrangère en parcourant tout le tenant.
  it('backs every foreign key of the drive schema with an index on its columns', async () => {
    const { rows } = await mdb.env.superuser.query<{ name: string }>(
      `select c.conname as name
         from pg_constraint c
         join pg_namespace n on n.oid = c.connamespace
        where n.nspname = 'drive' and c.contype = 'f'
          and not exists (
            select 1 from pg_index x
             where x.indrelid = c.conrelid
               and (x.indkey::int2[])[0:cardinality(c.conkey) - 1] = c.conkey
               -- Un index partiel « colonne is not null » sert aussi le contrôle d'égalité.
               and (x.indpred is null or pg_get_expr(x.indpred, x.indrelid) = (
                 select '(' || a.attname || ' IS NOT NULL)' from pg_attribute a
                  where a.attrelid = c.conrelid and a.attnum = c.conkey[cardinality(c.conkey)])))`,
    );
    expect(rows).toEqual([]);
  });

  // L'outbox (table de la plateforme) a un identifiant global ; ses lignes restent sous RLS.
  it('starts every foreign key and unique index of the drive schema with tenant_id', async () => {
    const { rows } = await mdb.env.superuser.query<{ name: string; first: string }>(
      `select c.conname as name, a.attname as first
         from pg_constraint c
         join pg_namespace n on n.oid = c.connamespace
         join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
        where n.nspname = 'drive' and c.contype in ('f', 'p', 'u')
          and c.conrelid <> 'drive.outbox'::regclass
       union all
       select i.relname, a.attname
         from pg_index x
         join pg_class i on i.oid = x.indexrelid
         join pg_namespace n on n.oid = i.relnamespace
         join pg_attribute a on a.attrelid = x.indrelid and a.attnum = x.indkey[0]
        where n.nspname = 'drive' and x.indisunique
          and x.indrelid <> 'drive.outbox'::regclass`,
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((r) => r.first !== 'tenant_id')).toEqual([]);
  });
});
