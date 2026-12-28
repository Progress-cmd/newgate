// Tri, filtre, recherche, récents et favoris (D-102).
import { AUTHZ_MIGRATIONS_DIR, createAuthzModule } from '@newgate/module-authz';
import { PLANS } from '@newgate/module-tenancy';
import { newId, parseTenantId } from '@newgate/platform';
import { startModuleTestDatabase, type ModuleTestDatabase } from '@newgate/platform/testing';
import { assertRlsCoverage } from '@newgate/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import {
  createDriveModule,
  DRIVE_MIGRATIONS_DIR,
  type DriveActor,
  type DriveApi,
  FavoriteLimitError,
  FILE_TYPES,
  fileTypeOf,
  MAX_FAVORITES,
  NotFoundError,
  ViewTimeoutError,
  normalizeName,
} from '../src/index.ts';

let mdb: ModuleTestDatabase;
let drive: DriveApi;
const A = parseTenantId(newId());
const B = parseTenantId(newId());
const carol: DriveActor = { userId: newId() };
const bob: DriveActor = { userId: newId() };

beforeAll(async () => {
  mdb = await startModuleTestDatabase({
    modules: [
      { module: 'authz', migrationsDir: AUTHZ_MIGRATIONS_DIR },
      { module: 'drive', migrationsDir: DRIVE_MIGRATIONS_DIR },
    ],
  });
  const unused = () => Promise.reject(new Error('stockage inutilisé par ces tests'));
  drive = createDriveModule({
    db: mdb.open('drive'),
    authz: createAuthzModule({ db: mdb.open('authz') }),
    tenancy: { getEntitlements: () => Promise.resolve(PLANS.free) },
    identity: { isActive: () => Promise.resolve(true), hasGroup: () => Promise.resolve(false) },
    storage: { put: unused, get: unused, delete: unused, abortUploads: unused },
    maxUploadBytes: 2 ** 30,
  });
});

afterAll(async () => {
  await mdb.close();
});

/** Un compte neuf du tenant A et sa racine : ses vues ne contiennent que ce que le test y met. */
async function someone(): Promise<{ me: DriveActor; root: string }> {
  const me = { userId: newId() };
  return { me, root: (await drive.getRoot(A, me)).nodeId };
}

async function file(
  parentId: string,
  rawName: string,
  opts: { size?: number; at?: string } = {},
): Promise<string> {
  const { name, key } = normalizeName(rawName);
  const [blobId, nodeId, size] = [newId(), newId(), opts.size ?? 3];
  const at = opts.at ?? '2026-01-01T00:00:00Z';
  await mdb.open('drive').withTenant(A, async (tx) => {
    await tx.execute(sql`
      insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256)
      values (${A}, ${blobId}, ${size}, decode(repeat('00', 32), 'hex'))`);
    await tx.execute(sql`
      insert into drive.nodes (tenant_id, node_id, kind, owner_id, root_id, parent_id, name, name_key,
                               blob_id, size_bytes, updated_at)
      select ${A}, ${nodeId}, 'file', owner_id, root_id, node_id, ${name}, ${key}, ${blobId}, ${size},
             ${at}::timestamptz
        from drive.nodes where node_id = ${parentId}`);
    await tx.execute(sql`
      insert into drive.usage (tenant_id, used_bytes, node_count) values (${A}, ${size}, 1)
      on conflict (tenant_id) do update
        set used_bytes = usage.used_bytes + ${size}, node_count = usage.node_count + 1`);
  });
  return nodeId;
}

const folder = async (me: DriveActor, parentId: string, name: string) =>
  (await drive.createFolder(A, me, parentId, name)).nodeId;

type ListOpts = Omit<Parameters<DriveApi['listChildren']>[3], 'limit' | 'cursor'>;

/** Tout le dossier, par pages de 2. */
async function walk(me: DriveActor, parentId: string, opts: ListOpts): Promise<string[]> {
  const names: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await drive.listChildren(A, me, parentId, {
      ...opts,
      limit: 2,
      ...(cursor === undefined ? {} : { cursor }),
    });
    names.push(...page.items.map((n) => n.name));
    cursor = page.next ?? undefined;
  } while (cursor !== undefined && names.length < 100);
  return names;
}

const found = async (me: DriveActor, q: string, type?: 'pdf' | 'other') =>
  (await drive.search(A, me, { q, limit: 50, ...(type === undefined ? {} : { type }) })).items.map(
    (n) => n.name,
  );

const recent = async (me: DriveActor) =>
  (await drive.listRecent(A, me, { limit: 50 })).items.map((n) => n.name);

const favorites = async (me: DriveActor) =>
  (await drive.listFavorites(A, me, { limit: 50 })).items.map((n) => n.name);

it('forces RLS on the favorites table', async () => {
  await assertRlsCoverage(mdb.env.superuser, 'drive');
});

describe('sort and filter', () => {
  it('walks every sort both ways, folders first, without a duplicate or a gap', async () => {
    const { me, root } = await someone();
    await folder(me, root, 'Zoé');
    await folder(me, root, 'Album');
    await folder(me, root, 'Musique');
    await file(root, 'b.pdf', { size: 5, at: '2026-03-01T00:00:00.123456Z' });
    await file(root, 'a.txt', { size: 5, at: '2026-03-01T00:00:00.123999Z' });
    await file(root, 'd.txt', { size: 1, at: '2026-05-01T00:00:00Z' });
    await file(root, 'c.txt', { size: 9, at: '2026-03-01T00:00:00.123456Z' });
    await file(root, 'e.txt', { size: 5, at: '2026-01-01T00:00:00Z' });

    const byName = ['Album', 'Musique', 'Zoé', 'a.txt', 'b.pdf', 'c.txt', 'd.txt', 'e.txt'];
    expect(await walk(me, root, {})).toEqual(byName);
    expect(await walk(me, root, { sort: 'name', order: 'asc' })).toEqual(byName);
    expect(await walk(me, root, { sort: 'name', order: 'desc' })).toEqual([
      ...['Zoé', 'Musique', 'Album'],
      ...['e.txt', 'd.txt', 'c.txt', 'b.pdf', 'a.txt'],
    ]);
    // À taille ou date égale (à la milliseconde), par nom.
    const bySize = ['Album', 'Musique', 'Zoé', 'd.txt', 'a.txt', 'b.pdf', 'e.txt', 'c.txt'];
    expect(await walk(me, root, { sort: 'size', order: 'asc' })).toEqual(bySize);
    expect(await walk(me, root, { sort: 'size', order: 'desc' })).toEqual([
      ...['Album', 'Musique', 'Zoé'],
      ...['c.txt', 'a.txt', 'b.pdf', 'e.txt', 'd.txt'],
    ]);
    await mdb.env.superuser.query(
      `update drive.nodes set updated_at = case name when 'Musique' then timestamptz '2026-01-01'
         else '2025-01-01' end where parent_id = $1 and kind = 'folder'`,
      [root],
    );
    expect(await walk(me, root, { sort: 'modified', order: 'asc' })).toEqual([
      ...['Album', 'Zoé', 'Musique'],
      ...['e.txt', 'a.txt', 'b.pdf', 'c.txt', 'd.txt'],
    ]);
    expect(await walk(me, root, { sort: 'modified', order: 'desc' })).toEqual([
      ...['Musique', 'Album', 'Zoé'],
      ...['d.txt', 'a.txt', 'b.pdf', 'c.txt', 'e.txt'],
    ]);
  });

  it('refuses the cursor of another sort, and one that Postgres could not read', async () => {
    const { me, root } = await someone();
    for (const n of ['a', 'b', 'c']) await file(root, n);
    const { next } = await drive.listChildren(A, me, root, { limit: 1, sort: 'size' });
    const cursor = next ?? '';
    await expect(drive.listChildren(A, me, root, { limit: 1, cursor })).rejects.toThrow(ZodError);
    await expect(
      drive.listChildren(A, me, root, { limit: 1, cursor, sort: 'size', order: 'desc' }),
    ).rejects.toThrow(ZodError);
    const forged = Buffer.from(
      JSON.stringify(['name', false, true, null, 'a\u0000', newId()]),
    ).toString('base64url');
    await expect(drive.listChildren(A, me, root, { limit: 1, cursor: forged })).rejects.toThrow(
      ZodError,
    );
  });

  it('pages past a name of 255 ideograms', async () => {
    const { me, root } = await someone();
    const long = '漢'.repeat(255);
    await file(root, long);
    await file(root, `${'漢'.repeat(254)}龍`);
    expect(await walk(me, root, {})).toHaveLength(2);
    const { next } = await drive.listChildren(A, me, root, { limit: 1 });
    expect((next ?? '').length).toBeLessThanOrEqual(2048);
  });

  it('keeps only the files of a type, and gives the type of each', async () => {
    const { me, root } = await someone();
    await folder(me, root, 'dossier.pdf');
    const all = ['RAPPORT.PDF', 'a.pdf', 'b.docx', 'c.tar.gz', '.pdf', 'pdf', 'Été.Md', 'x.y.png'];
    for (const n of all) await file(root, n);
    expect(await walk(me, root, { type: 'pdf' })).toEqual(['a.pdf', 'RAPPORT.PDF']);
    // Le filtre SQL et la fonction disent la même chose.
    const items = (await drive.listChildren(A, me, root, { limit: 200 })).items;
    expect(items.find((n) => n.kind === 'folder')?.type).toBeNull();
    for (const type of FILE_TYPES) {
      const expected = items.filter((n) => n.kind === 'file' && fileTypeOf(n.name) === type);
      expect(await walk(me, root, { type })).toEqual(expected.map((n) => n.name));
      expect(expected.every((n) => n.type === type)).toBe(true);
    }
  });
});

describe('search', () => {
  it('ignores case, accents, normalization and the order of words', async () => {
    const { me, root } = await someone();
    const box = await folder(me, root, 'Papiers');
    await file(box, 'Avis d’Imposition.pdf');
    await file(box, 'résumé.txt');
    await file(box, 'Facture mars 2026.pdf');
    await file(box, 'Œuvre.txt');
    expect(await found(me, 'imposition')).toEqual(['Avis d’Imposition.pdf']);
    for (const q of ['resume', 'résumé'.normalize('NFC'), 'RÉSUMÉ'.normalize('NFD')]) {
      expect(await found(me, q)).toEqual(['résumé.txt']);
    }
    expect(await found(me, '  2026   facture ')).toEqual(['Facture mars 2026.pdf']);
    expect(await found(me, '2025 facture')).toEqual([]);
    expect(await found(me, 'œuvre')).toEqual(['Œuvre.txt']);
    expect(await found(me, 'papiers')).toEqual(['Papiers']);
    await file(box, 'ΟΔΟΣΗΜΑΝΣΗ.txt');
    expect(await found(me, 'ΟΔΟΣ')).toEqual(['ΟΔΟΣΗΜΑΝΣΗ.txt']);
    await file(box, 'ΔΡΟΜΟΣ');
    expect(await found(me, 'δρομος')).toEqual(['ΔΡΟΜΟΣ']);
  });

  it('takes %, _, quotes and backslashes as plain characters', async () => {
    const { me, root } = await someone();
    for (const n of ['100%.txt', '100.txt', 'a_b.txt', 'ab.txt', "l'été.txt"]) await file(root, n);
    expect(await found(me, '%')).toEqual(['100%.txt']);
    expect(await found(me, '_')).toEqual(['a_b.txt']);
    expect(await found(me, "'")).toEqual(["l'été.txt"]);
    expect(await found(me, '\\')).toEqual([]);
  });

  it('gives the path, folders first, by pages, and filters by type', async () => {
    const { me, root } = await someone();
    const a = await folder(me, root, 'Banque');
    const b = await folder(me, a, 'Banque 2026');
    await file(b, 'banque.pdf');
    await file(root, 'banque.txt');
    const names: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await drive.search(A, me, {
        q: 'banque',
        limit: 1,
        ...(cursor === undefined ? {} : { cursor }),
      });
      names.push(...page.items.map((n) => n.name));
      cursor = page.next ?? undefined;
    } while (cursor !== undefined && names.length < 10);
    expect(names).toEqual(['Banque', 'Banque 2026', 'banque.pdf', 'banque.txt']);
    const [pdf] = (await drive.search(A, me, { q: 'banque', type: 'pdf', limit: 9 })).items;
    expect(pdf?.path).toEqual([
      { nodeId: root, name: '' },
      { nodeId: a, name: 'Banque' },
      { nodeId: b, name: 'Banque 2026' },
    ]);
    expect(pdf?.path).toEqual((await drive.getNode(A, me, pdf?.nodeId ?? '')).path);
  });

  it('hides what lies under a trashed folder, until it is restored', async () => {
    const { me, root } = await someone();
    const top = await folder(me, root, 'Haut');
    const low = await folder(me, top, 'Bas');
    const id = await file(low, 'secret.txt', { at: '2026-02-01T00:00:00Z' });
    await drive.setFavorite(A, me, id, true);
    const views = async () => [await found(me, 'secret'), await recent(me), await favorites(me)];
    expect(await views()).toEqual([['secret.txt'], ['secret.txt'], ['secret.txt']]);
    await drive.trash(A, me, top);
    expect(await views()).toEqual([[], [], []]);
    expect(await found(me, 'bas')).toEqual([]);
    await drive.restore(A, me, top);
    expect(await views()).toEqual([['secret.txt'], ['secret.txt'], ['secret.txt']]);
    await drive.trash(A, me, id);
    expect(await views()).toEqual([[], [], []]);
  });

  it('filters by type, by date and by both, with or without a text (D-130)', async () => {
    const me: DriveActor = { userId: newId() };
    const root = (await drive.getRoot(A, me)).nodeId;
    const box = await folder(me, root, 'Boîte');
    await file(box, 'vieux.pdf', { at: '2026-01-10T00:00:00Z' });
    await file(box, 'neuf.pdf', { at: '2026-03-10T12:00:00Z' });
    await file(root, 'neuf.md', { at: '2026-03-10T12:00:00Z' });
    const names = async (opts: Omit<Parameters<DriveApi['search']>[2], 'limit'>) =>
      (await drive.search(A, me, { ...opts, limit: 50 })).items.map((n) => n.name);
    expect(await names({ type: 'pdf' })).toEqual(['neuf.pdf', 'vieux.pdf']);
    expect(await names({ type: 'text' })).toEqual(['neuf.md']);
    expect(await names({ type: 'folder' })).toEqual(['Boîte']);
    const march = { since: '2026-03-01T00:00:00+01:00', before: '2026-04-01T00:00:00+02:00' };
    expect(await names({ q: 'eu', ...march })).toEqual(['neuf.md', 'neuf.pdf']);
    expect(await names({ type: 'pdf', before: '2026-02-01T00:00:00Z' })).toEqual(['vieux.pdf']);
    // Un décalage que Postgres ne lit pas (15:59 au plus) : l'instant, lui, est bon.
    expect(await names({ type: 'pdf', since: '2026-03-01T00:00:00+23:00' })).toEqual(['neuf.pdf']);
    // Le début est compris, la fin non.
    const at = '2026-03-10T12:00:00Z';
    expect(await names({ type: 'pdf', since: at })).toEqual(['neuf.pdf']);
    expect(await names({ type: 'pdf', before: at })).toEqual(['vieux.pdf']);
  });

  it('refuses to search for nothing, and dates or owners that are none', async () => {
    const me: DriveActor = { userId: newId() };
    for (const opts of [
      {},
      { since: 'hier' },
      { before: '2026-01-01' },
      { since: '2026-02-30T00:00:00Z' },
      { since: '0000-01-01T00:00:00Z' },
      { before: '9999-12-31T23:59:59-01:00' },
      { owner: 'alice' },
    ]) {
      await expect(
        drive.search(A, me, { ...opts, limit: 5 }),
        JSON.stringify(opts),
      ).rejects.toThrow(ZodError);
    }
  });

  it('pages through namesakes, in search and in favorites', async () => {
    const { me, root } = await someone();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const id = await file(await folder(me, root, `d${String(i)}`), 'bis.txt');
      await drive.setFavorite(A, me, id, true);
      ids.push(id);
    }
    type Page = Awaited<ReturnType<DriveApi['search']>>;
    const pages = async (read: (at: { cursor?: string }) => Promise<Page>) => {
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await read(cursor === undefined ? {} : { cursor });
        seen.push(...page.items.map((n) => n.nodeId));
        cursor = page.next ?? undefined;
      } while (cursor !== undefined && seen.length < 20);
      return seen;
    };
    const sorted = [...ids].sort();
    expect(await pages((at) => drive.search(A, me, { q: 'bis', limit: 2, ...at }))).toEqual(sorted);
    expect(await pages((at) => drive.listFavorites(A, me, { limit: 2, ...at }))).toEqual(sorted);
  });

  it('keeps a folder trashed on its own hidden when only its parent is restored', async () => {
    const { me, root } = await someone();
    const top = await folder(me, root, 'Haut');
    const low = await folder(me, top, 'Bas');
    await drive.setFavorite(A, me, await file(low, 'secret.txt'), true);
    await drive.trash(A, me, low);
    await drive.trash(A, me, top);
    await drive.restore(A, me, top);
    expect([await found(me, 'secret'), await recent(me), await favorites(me)]).toEqual([
      [],
      [],
      [],
    ]);
    expect(await found(me, 'haut')).toEqual(['Haut']);
  });

  it('stays fast with thousands of folders in the trash', async () => {
    const { me, root } = await someone();
    await mdb.open('drive').withTenant(A, async (tx) => {
      const blob = newId();
      await tx.execute(sql`
        insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256)
        values (${A}, ${blob}, 3, decode(repeat('00', 32), 'hex'))`);
      await tx.execute(sql`
        insert into drive.nodes (tenant_id, node_id, kind, owner_id, root_id, parent_id, name, name_key,
                                 trashed_at)
        select ${A}, gen_random_uuid(), 'folder', ${me.userId}, ${root}, ${root}, 'd' || i, 'd' || i, now()
          from generate_series(1, 5000) i`);
      await tx.execute(sql`
        insert into drive.nodes (tenant_id, node_id, kind, owner_id, root_id, parent_id, name, name_key,
                                 blob_id)
        select ${A}, gen_random_uuid(), 'file', ${me.userId}, ${root}, ${root}, 'f' || i, 'f' || i, ${blob}
          from generate_series(1, 20000) i`);
    });
    // L'estimation du nombre de dossiers masqués, faite d'après les statistiques, donnait un plan de plusieurs secondes.
    await mdb.env.superuser.query('analyze drive.nodes');
    const start = performance.now();
    expect(await found(me, 'f')).toHaveLength(50);
    expect(await recent(me)).toHaveLength(50);
    expect(await favorites(me)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it('gives up on a view that lasts too long, instead of holding a connection', async () => {
    const { me } = await someone();
    const client = await mdb.env.superuser.connect();
    try {
      await client.query('begin; lock table drive.nodes in access exclusive mode');
      await expect(drive.search(A, me, { q: 'a', limit: 5 })).rejects.toThrow(ViewTimeoutError);
    } finally {
      await client.query('rollback');
      client.release();
    }
  }, 15_000);

  it('refuses an empty, too long or unreadable text', async () => {
    const { me } = await someone();
    const bad = ['', '   ', '\u0301', 'a'.repeat(101), 'a b c d e f g h i', 'a\u0000', '\ud800'];
    for (const q of bad) {
      await expect(drive.search(A, me, { q, limit: 5 }), JSON.stringify(q)).rejects.toThrow(
        ZodError,
      );
    }
  });
});

describe('recent', () => {
  it('lists files only, last modified first', async () => {
    const { me, root } = await someone();
    const box = await folder(me, root, 'Dossier');
    await file(root, 'vieux.txt', { at: '2025-01-01T00:00:00Z' });
    await file(box, 'neuf.txt', { at: '2026-06-01T00:00:00Z' });
    await file(root, 'milieu.txt', { at: '2026-01-01T00:00:00Z' });
    expect(await recent(me)).toEqual(['neuf.txt', 'milieu.txt', 'vieux.txt']);
    const { items } = await drive.listRecent(A, me, { limit: 1 });
    expect(items.map((n) => n.path.map((p) => p.name))).toEqual([['', 'Dossier']]);
    await expect(drive.listRecent(A, me, { limit: 51 })).rejects.toThrow(ZodError);
  });
});

it('keeps the date of the content when a file is moved, renamed, trashed or restored', async () => {
  const { me, root } = await someone();
  const box = await folder(me, root, 'Dossier');
  const at = '2020-01-01T00:00:00.000Z';
  const id = await file(root, 'vieux.txt', { at });
  await drive.updateNode(A, me, id, { parentId: box, name: 'ancien.txt' });
  await drive.trash(A, me, id);
  expect((await drive.restore(A, me, id)).updatedAt).toBe(at);
});

describe('favorites', () => {
  it('adds and removes, any number of times, and marks the nodes everywhere', async () => {
    const { me, root } = await someone();
    const box = await folder(me, root, 'Dossier');
    const id = await file(box, 'a.txt');
    for (let i = 0; i < 2; i++) await drive.setFavorite(A, me, id, true);
    await drive.setFavorite(A, me, box, true);
    expect(await favorites(me)).toEqual(['Dossier', 'a.txt']);
    expect((await drive.getNode(A, me, id)).favorite).toBe(true);
    expect((await drive.listChildren(A, me, box, { limit: 9 })).items[0]?.favorite).toBe(true);
    expect((await drive.updateNode(A, me, id, { name: 'b.txt' })).favorite).toBe(true);
    for (let i = 0; i < 2; i++) await drive.setFavorite(A, me, id, false);
    expect(await favorites(me)).toEqual(['Dossier']);
    expect((await drive.getNode(A, me, id)).favorite).toBe(false);
  });

  it('refuses the root, a trashed node and an unknown one', async () => {
    const { me, root } = await someone();
    const id = await file(root, 'a.txt');
    await drive.trash(A, me, id);
    for (const target of [root, id, newId(), 'pas-un-uuid']) {
      await expect(drive.setFavorite(A, me, target, true)).rejects.toThrow(NotFoundError);
    }
  });

  it('removes a favorite that the trash hides', async () => {
    const { me, root } = await someone();
    const box = await folder(me, root, 'Dossier');
    const id = await file(box, 'a.txt');
    await drive.setFavorite(A, me, id, true);
    await drive.trash(A, me, box);
    await drive.setFavorite(A, me, id, false);
    await drive.restore(A, me, box);
    expect(await favorites(me)).toEqual([]);
  });

  it('answers not found when the node is erased while the favorite waits for its turn', async () => {
    const { me, root } = await someone();
    const id = await file(root, 'a.txt');
    let pending: Promise<unknown> = Promise.resolve();
    await mdb.open('drive').withTenant(A, async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('drive.favorites'), hashtext(${me.userId}))`,
      );
      pending = drive.setFavorite(A, me, id, true).catch((error: unknown) => error);
      await vi.waitFor(async () => {
        const { rows } = await mdb.env.superuser.query(
          "select 1 from pg_locks where locktype = 'advisory' and not granted",
        );
        expect(rows).toHaveLength(1);
      });
      await mdb.env.superuser.query('delete from drive.nodes where node_id = $1', [id]);
    });
    expect(await pending).toBeInstanceOf(NotFoundError);
  });

  it('forgets a favorite when the trash is emptied', async () => {
    const { me, root } = await someone();
    const box = await folder(me, root, 'Dossier');
    await drive.setFavorite(A, me, await file(box, 'a.txt'), true);
    await drive.trash(A, me, box);
    await drive.emptyTrash(A, me);
    const { rows } = await mdb.env.superuser.query(
      'select count(*)::int as n from drive.favorites where user_id = $1',
      [me.userId],
    );
    expect(rows).toEqual([{ n: 0 }]);
  });

  it('stops at the limit, even with concurrent calls, and still accepts a repeat', async () => {
    const { me, root } = await someone();
    const first = await file(root, 'premier.txt');
    await drive.setFavorite(A, me, first, true);
    await mdb.open('drive').withTenant(A, async (tx) => {
      await tx.execute(sql`
        insert into drive.nodes (tenant_id, node_id, kind, owner_id, root_id, parent_id, name, name_key)
        select ${A}, gen_random_uuid(), 'folder', ${me.userId}, ${root}, ${root}, 'd' || i, 'd' || i
          from generate_series(1, ${MAX_FAVORITES - 2}) i`);
      await tx.execute(sql`
        insert into drive.favorites (tenant_id, user_id, node_id)
        select tenant_id, owner_id, node_id from drive.nodes
         where root_id = ${root} and kind = 'folder'`);
    });
    const extra = await Promise.all(['x', 'y', 'z'].map((n) => file(root, n)));
    const results = await Promise.allSettled(extra.map((id) => drive.setFavorite(A, me, id, true)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(FavoriteLimitError);
    }
    await drive.setFavorite(A, me, first, true);
  });
});

it('shows nothing of a user to Bob (other tenant) and Carol (same tenant)', async () => {
  const { me, root } = await someone();
  const id = await file(root, 'confidentiel.txt');
  await drive.setFavorite(A, me, id, true);
  for (const [tenant, actor] of [
    [B, bob],
    [A, carol],
  ] as const) {
    // Avant puis après la création de sa propre racine.
    for (let i = 0; i < 2; i++) {
      const empty = { items: [], next: null };
      expect(await drive.search(tenant, actor, { q: 'confidentiel', limit: 9 })).toEqual(empty);
      expect(await drive.listRecent(tenant, actor, { limit: 9 })).toEqual(empty);
      expect(await drive.listFavorites(tenant, actor, { limit: 9 })).toEqual(empty);
      await drive.getRoot(tenant, actor);
    }
    await expect(drive.setFavorite(tenant, actor, id, true)).rejects.toThrow(NotFoundError);
    await expect(drive.setFavorite(tenant, actor, id, false)).rejects.toThrow(NotFoundError);
  }
  expect((await drive.getNode(A, me, id)).favorite).toBe(true);
});
