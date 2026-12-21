import { randomBytes } from 'node:crypto';
import { ListObjectsV2Command } from '@aws-sdk/client-s3';
import { type ModuleDatabase, newId, type TenantId } from '@newgate/platform';
import { assertRlsCoverage } from '@newgate/testing';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as uploads from '../src/infra/uploads.ts';
import { MAX_VERSIONS, releaseBlobs, replaceContent } from '../src/infra/versions.ts';
import { BLOBS_DISCARDED, blobKey, type DriveActor, NotFoundError } from '../src/index.ts';
import {
  BUCKET,
  type DriveFixture,
  readAll,
  startDriveFixture,
  streamOf,
  uploadFile,
} from './support.ts';

let f: DriveFixture;
let db: ModuleDatabase;

beforeAll(async () => {
  f = await startDriveFixture();
  db = f.mdb.open('drive');
});

afterAll(async () => {
  await f.close();
});

async function rows<T>(query: string, params: unknown[]): Promise<T[]> {
  return (await f.mdb.env.superuser.query(query, params)).rows as T[];
}

const currentBlob = async (nodeId: string) =>
  (
    await rows<{ blob_id: string }>(`select blob_id from drive.nodes where node_id = $1`, [nodeId])
  )[0]?.blob_id;

const versionsOf = (nodeId: string) =>
  rows<{ version_id: string; blob_id: string; author_id: string; size: number }>(
    `select version_id, blob_id, author_id, size_bytes::int as size from drive.versions
      where node_id = $1 order by created_at desc, version_id desc`,
    [nodeId],
  );

/** Espace utilisé, vérifié égal à la somme des contenus (D-45). */
async function used(t: TenantId): Promise<number> {
  const [r] = await rows<{ used: number; blobs: number }>(
    `select used_bytes::int as used,
            (select coalesce(sum(size_bytes), 0) from drive.blobs where tenant_id = $1)::int as blobs
       from drive.usage where tenant_id = $1`,
    [t],
  );
  expect(r?.used).toBe(r?.blobs);
  return r?.used ?? -1;
}

async function fileOf(size: number) {
  const { t, actor, root } = await f.tenant();
  const node = await uploadFile(f.drive, t, actor, root, 'note.docx', randomBytes(size));
  return { t, actor, root, nodeId: node.nodeId };
}

/** Remplace le contenu sans passer par S3 : seule la base est en jeu ici. */
async function replace(
  t: TenantId,
  nodeId: string,
  size: number,
  opts: { archive?: boolean; authorId?: string } = {},
) {
  const blobId = newId();
  const { orphanBlobIds } = await db.withTenant(t, async (tx) => {
    await uploads.reserve(tx, size, Number.MAX_SAFE_INTEGER);
    await uploads.insertBlob(tx, t, {
      blobId,
      sizeBytes: size,
      sha256: randomBytes(32),
      origin: 'upload',
      createdBy: null,
    });
    await uploads.release(tx, size, true);
    return replaceContent(
      tx,
      t,
      nodeId,
      { blobId, sizeBytes: size, authorId: opts.authorId ?? newId() },
      { archive: opts.archive ?? true },
    );
  });
  return { blobId, orphanBlobIds };
}

describe('drive versions (model)', () => {
  it('archives the replaced content with its author', async () => {
    const { t, actor, nodeId } = await fileOf(10);
    const old = await currentBlob(nodeId);
    const bot = newId();
    const { blobId, orphanBlobIds } = await replace(t, nodeId, 7, { authorId: bot });
    expect(orphanBlobIds).toEqual([]);
    expect(await currentBlob(nodeId)).toBe(blobId);
    expect(await versionsOf(nodeId)).toMatchObject([
      { blob_id: old, author_id: actor.userId, size: 10 },
    ]);
    expect(await used(t)).toBe(17);
    await replace(t, nodeId, 1);
    expect((await versionsOf(nodeId))[0]).toMatchObject({ blob_id: blobId, author_id: bot });
    expect((await f.drive.getNode(t, actor, nodeId)).sizeBytes).toBe(1);
  });

  it('frees the replaced content when it is not archived', async () => {
    const { t, nodeId } = await fileOf(10);
    const old = await currentBlob(nodeId);
    const { orphanBlobIds } = await replace(t, nodeId, 7, { archive: false });
    expect(orphanBlobIds).toEqual([old]);
    expect(await versionsOf(nodeId)).toEqual([]);
    expect(await used(t)).toBe(7);
  });

  it('keeps 30 versions and drops the oldest', async () => {
    const { t, nodeId } = await fileOf(1);
    const first = await currentBlob(nodeId);
    for (let i = 0; i < MAX_VERSIONS; i++) {
      expect((await replace(t, nodeId, 1)).orphanBlobIds).toEqual([]);
    }
    expect((await replace(t, nodeId, 1)).orphanBlobIds).toEqual([first]);
    expect(MAX_VERSIONS).toBe(30);
    expect(await versionsOf(nodeId)).toHaveLength(30);
    expect(await used(t)).toBe(31);
  });

  it('loses no content when restoring back and forth at the limit', async () => {
    const { t, actor, nodeId } = await fileOf(1);
    for (let i = 0; i < MAX_VERSIONS; i++) await replace(t, nodeId, 1);
    const contents = async () =>
      [
        ...new Set([
          await currentBlob(nodeId),
          ...(await versionsOf(nodeId)).map((v) => v.blob_id),
        ]),
      ].sort();
    const before = await contents();
    expect(before).toHaveLength(31);
    const latest = await currentBlob(nodeId);
    const middle = (await versionsOf(nodeId))[15];
    await f.drive.restoreVersion(t, actor, nodeId, middle?.version_id ?? '');
    expect(await currentBlob(nodeId)).toBe(middle?.blob_id);
    expect(await contents()).toEqual(before);
    const undo = (await versionsOf(nodeId)).find((v) => v.blob_id === latest);
    await f.drive.restoreVersion(t, actor, nodeId, undo?.version_id ?? '');
    expect(await currentBlob(nodeId)).toBe(latest);
    expect(await contents()).toEqual(before);
    expect(await versionsOf(nodeId)).toHaveLength(30);
    expect(await used(t)).toBe(31);
  });

  it('orders versions by replacement, not by the start of the transactions', async () => {
    const { t, nodeId } = await fileOf(1);
    const late = newId();
    let first = '';
    await db.withTenant(t, async (tx) => {
      // Cette transaction commence avant l'autre, mais remplace après elle.
      await uploads.reserve(tx, 0, Number.MAX_SAFE_INTEGER);
      await tx.execute(`select now()`);
      await uploads.insertBlob(tx, t, {
        blobId: late,
        sizeBytes: 0,
        sha256: randomBytes(32),
        origin: 'upload',
        createdBy: null,
      });
      // Connexion du superutilisateur : le quota est verrouillé par la transaction en cours.
      first = newId();
      await f.mdb.env.superuser.query(
        `insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256)
         values ($1, $2, 0, sha256(''::bytea))`,
        [t, first],
      );
      await f.mdb.env.superuser.query(
        `insert into drive.versions
           (tenant_id, version_id, node_id, blob_id, size_bytes, author_id, content_at)
         select tenant_id, $2, node_id, $3, 0, owner_id, clock_timestamp()
           from drive.nodes where node_id = $1`,
        [nodeId, newId(), first],
      );
      await replaceContent(
        tx,
        t,
        nodeId,
        { blobId: late, sizeBytes: 0, authorId: newId() },
        { archive: true },
      );
    });
    expect((await versionsOf(nodeId))[1]?.blob_id).toBe(first);
  });

  it('never frees a content that is still referenced', async () => {
    const { t, nodeId } = await fileOf(10);
    const old = await currentBlob(nodeId);
    const { blobId } = await replace(t, nodeId, 7);
    const ids = [old ?? '', blobId];
    expect(await db.withTenant(t, (tx) => releaseBlobs(tx, ids))).toEqual({
      blobIds: [],
      bytes: 0,
    });
    expect(await used(t)).toBe(17);
  });

  it('erases the versions with the trash', async () => {
    const { t, actor, nodeId } = await fileOf(10);
    const old = await currentBlob(nodeId);
    const { blobId } = await replace(t, nodeId, 7);
    await f.drive.trash(t, actor, nodeId);
    await f.drive.emptyTrash(t, actor);
    expect(await used(t)).toBe(0);
    const events = await rows<{ payload: { blobIds: string[] } }>(
      `select payload from drive.outbox where tenant_id = $1 and type = $2`,
      [t, BLOBS_DISCARDED],
    );
    expect(events.flatMap((e) => e.payload.blobIds).sort()).toEqual([old, blobId].sort());
  });

  it('reads and archives a file from before the versions', async () => {
    const { t, actor, nodeId } = await fileOf(10);
    const old = await currentBlob(nodeId);
    await rows(
      `update drive.nodes set content_author_id = null, content_at = null,
              created_at = '2026-01-02T03:04:05Z' where node_id = $1`,
      [nodeId],
    );
    const legacy = { sizeBytes: 10, authorId: actor.userId, at: '2026-01-02T03:04:05.000Z' };
    const pending = {
      status: 'pending',
      reason: null,
      signature: null,
      released: false,
      mine: true,
    };
    expect(await f.drive.listVersions(t, actor, nodeId)).toEqual([
      { versionId: null, ...legacy, scan: pending },
    ]);
    await replace(t, nodeId, 7);
    expect((await f.drive.listVersions(t, actor, nodeId))[1]).toMatchObject(legacy);
    expect((await versionsOf(nodeId))[0]?.blob_id).toBe(old);
  });

  it('empties the trash after a restoration, publishing each content once', async () => {
    const { t, actor, nodeId } = await fileOf(10);
    const old = await currentBlob(nodeId);
    const { blobId } = await replace(t, nodeId, 7);
    const [version] = await versionsOf(nodeId);
    await f.drive.restoreVersion(t, actor, nodeId, version?.version_id ?? '');
    // Le contenu d'origine est maintenant cité deux fois : par le fichier et par une version.
    expect((await versionsOf(nodeId)).map((v) => v.blob_id)).toEqual([blobId, old]);
    await f.drive.trash(t, actor, nodeId);
    await f.drive.emptyTrash(t, actor);
    expect(await used(t)).toBe(0);
    const events = await rows<{ payload: { blobIds: string[] } }>(
      `select payload from drive.outbox where tenant_id = $1 and type = $2`,
      [t, BLOBS_DISCARDED],
    );
    expect(events.flatMap((e) => e.payload.blobIds).sort()).toEqual([old, blobId].sort());
  });

  it('keeps the usage and every content through concurrent restorations and an emptying', async () => {
    for (let i = 0; i < 5; i++) {
      const { t, actor, root, nodeId } = await fileOf(10);
      const blobs = [await currentBlob(nodeId)];
      for (const size of [7, 5]) blobs.push((await replace(t, nodeId, size)).blobId);
      const gone = await uploadFile(f.drive, t, actor, root, 'jeté.docx', randomBytes(3));
      await f.drive.trash(t, actor, gone.nodeId);
      const [b, a] = await versionsOf(nodeId);
      await Promise.all([
        f.drive.restoreVersion(t, actor, nodeId, a?.version_id ?? ''),
        f.drive.emptyTrash(t, actor),
        f.drive.restoreVersion(t, actor, nodeId, b?.version_id ?? ''),
      ]);
      expect(await used(t)).toBe(22);
      const kept = (await versionsOf(nodeId)).map((v) => v.blob_id);
      expect([...new Set([...kept, await currentBlob(nodeId)])].sort()).toEqual([...blobs].sort());
      // L'une après l'autre : la seconde archive ce que la première a remis, pas le même contenu.
      expect(kept.filter((blob) => blob === blobs[2])).toHaveLength(1);
    }
  });

  it('isolates versions between tenants', async () => {
    const { t, nodeId } = await fileOf(10);
    await replace(t, nodeId, 7);
    const bob = await f.tenant();
    const seen = await db.withTenant(bob.t, (tx) => tx.execute(`select 1 from drive.versions`));
    expect(seen.rows).toEqual([]);
    await assertRlsCoverage(f.mdb.env.superuser, 'drive');
  });
});

/** Un fichier d'Alice au contenu A puis B, tous deux réellement dans S3. */
async function edited() {
  const { t, actor, root } = await f.tenant();
  const a = randomBytes(10);
  const b = randomBytes(7);
  const { nodeId } = await uploadFile(f.drive, t, actor, root, 'note.docx', a);
  const { blobId } = await replace(t, nodeId, b.length, { authorId: actor.userId });
  await f.storage.put(blobKey(t, blobId), streamOf(b), b.length);
  const list = await f.drive.listVersions(t, actor, nodeId);
  return { t, actor, root, nodeId, a, b, versionId: list[1]?.versionId ?? '' };
}

async function fetchBytes(t: TenantId, actor: DriveActor, nodeId: string, versionId?: string) {
  const { url } = await f.drive.issueDownload(t, actor, nodeId, versionId);
  const res = await f.drive.openDownload(url.split('/').at(-1) ?? '', {});
  return { res, bytes: res === null ? null : await readAll(res.body) };
}

const objectsOf = async (t: TenantId) =>
  (await f.client.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: `t/${t}/` }))).KeyCount;

describe('drive versions (API)', () => {
  it('lists the current content first, then the versions', async () => {
    const { t, actor, nodeId } = await edited();
    const list = await f.drive.listVersions(t, actor, nodeId);
    expect(list.map((v) => [v.versionId === null, v.sizeBytes, v.authorId])).toEqual([
      [true, 7, actor.userId],
      [false, 10, actor.userId],
    ]);
    expect(Date.parse(list[0]?.at ?? '')).toBeGreaterThanOrEqual(Date.parse(list[1]?.at ?? ''));
  });

  it('restores a version and keeps the replaced content, without any copy', async () => {
    const { t, actor, nodeId, a, versionId } = await edited();
    const before = { used: await used(t), objects: await objectsOf(t) };
    expect(await f.drive.restoreVersion(t, actor, nodeId, versionId)).toMatchObject({
      nodeId,
      sizeBytes: 10,
    });
    expect((await fetchBytes(t, actor, nodeId)).bytes?.equals(a)).toBe(true);
    const list = await f.drive.listVersions(t, actor, nodeId);
    expect(list.map((v) => v.sizeBytes)).toEqual([10, 7, 10]);
    expect({ used: await used(t), objects: await objectsOf(t) }).toEqual(before);
  });

  it('does nothing when the version is already the current content', async () => {
    const { t, actor, nodeId, versionId } = await edited();
    await f.drive.restoreVersion(t, actor, nodeId, versionId);
    await f.drive.restoreVersion(t, actor, nodeId, versionId);
    expect(await f.drive.listVersions(t, actor, nodeId)).toHaveLength(3);
  });

  it('downloads a version under the current name of the file', async () => {
    const { t, actor, nodeId, a, versionId } = await edited();
    await f.drive.updateNode(t, actor, nodeId, { name: 'rapport.docx' });
    const { res, bytes } = await fetchBytes(t, actor, nodeId, versionId);
    expect(bytes?.equals(a)).toBe(true);
    expect(res?.headers['content-disposition']).toContain('filename="rapport.docx"');
  });

  it('kills the ticket of a version with the version', async () => {
    const { t, actor, nodeId, versionId } = await edited();
    const { url } = await f.drive.issueDownload(t, actor, nodeId, versionId);
    for (let i = 0; i < MAX_VERSIONS; i++) await replace(t, nodeId, 1);
    expect(await f.drive.openDownload(url.split('/').at(-1) ?? '', {})).toBeNull();
  });

  it('answers not-found for folders, unknown versions and versions of another file', async () => {
    const { t, actor, root, nodeId, versionId } = await edited();
    const other = await uploadFile(f.drive, t, actor, root, 'autre.docx', randomBytes(3));
    const folder = await f.drive.createFolder(t, actor, root, 'Dossier');
    const { drive } = f;
    for (const attempt of [
      () => drive.listVersions(t, actor, folder.nodeId),
      () => drive.restoreVersion(t, actor, nodeId, newId()),
      () => drive.restoreVersion(t, actor, nodeId, 'pas-un-uuid'),
      () => drive.restoreVersion(t, actor, other.nodeId, versionId),
      () => drive.issueDownload(t, actor, other.nodeId, versionId),
      () => drive.listVersions(t, { userId: newId() }, nodeId),
      () => drive.restoreVersion(t, { userId: newId() }, nodeId, versionId),
      () => drive.issueDownload(t, { userId: newId() }, nodeId, versionId),
    ]) {
      await expect(attempt()).rejects.toBeInstanceOf(NotFoundError);
    }
  });
});

describe('download ticket while the content changes', () => {
  /**
   * Transaction tenue ouverte qui fait ce que fait un enregistrement ou un élagage (replaceContent) :
   * elle verrouille le fichier, puis détache un contenu et le supprime. La demande de ticket part
   * après le verrou du fichier ; `then` s'exécute une fois la demande bloquée, puis tout est validé.
   */
  async function whileReplacing(nodeId: string, then: (client: PoolClient) => Promise<void>) {
    const client = await f.mdb.env.superuser.connect();
    await client.query('begin');
    await client.query(`select 1 from drive.nodes where node_id = $1 for update`, [nodeId]);
    return {
      async commitWhen<T>(
        request: Promise<T>,
      ): Promise<{ request: PromiseSettledResult<T>; save: PromiseSettledResult<void> }> {
        const settled = Promise.allSettled([request]).then(([r]) => r);
        for (let i = 0; ; i++) {
          // La demande de ticket seulement : pas un autre processus en attente sur le serveur.
          const { rows: waiting } = await f.mdb.env.superuser.query(
            `select 1 from pg_stat_activity
              where wait_event_type = 'Lock' and datname = current_database()
                and application_name = 'newgate:drive'`,
          );
          if (waiting.length > 0) break;
          if (i > 100) throw new Error('la demande de ticket ne s’est jamais bloquée');
          await new Promise((r) => setTimeout(r, 50));
        }
        const [save] = await Promise.allSettled([
          (async () => {
            await then(client);
            await client.query('commit');
          })(),
        ]);
        if (save.status === 'rejected') await client.query('rollback');
        client.release();
        return { request: await settled, save };
      },
    };
  }

  it('gives a ticket for the new content when a save replaces the current one', async () => {
    const { t, actor, nodeId } = await edited();
    const old = await currentBlob(nodeId);
    const blobId = newId();
    const save = await whileReplacing(nodeId, async (c) => {
      await c.query(
        `insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256) values ($1, $2, 1, $3)`,
        [t, blobId, randomBytes(32)],
      );
      await c.query(`update drive.nodes set blob_id = $1, size_bytes = 1 where node_id = $2`, [
        blobId,
        nodeId,
      ]);
      await c.query(`delete from drive.blobs where blob_id = $1`, [old]);
    });
    const result = await save.commitWhen(f.drive.issueDownload(t, actor, nodeId));
    expect(result.save.status).toBe('fulfilled');
    expect(result.request.status).toBe('fulfilled');
    const tickets = await rows<{ blob_id: string }>(
      `select blob_id from drive.download_tickets where node_id = $1`,
      [nodeId],
    );
    expect(tickets.map((r) => r.blob_id)).toEqual([blobId]);
  });

  it('answers not-found, without deadlock, when the save prunes the version meanwhile', async () => {
    const { t, actor, nodeId, versionId } = await edited();
    const [version] = await versionsOf(nodeId);
    const prune = await whileReplacing(nodeId, async (c) => {
      await c.query(`delete from drive.versions where version_id = $1`, [versionId]);
      await c.query(`delete from drive.blobs where blob_id = $1`, [version?.blob_id]);
    });
    const result = await prune.commitWhen(f.drive.issueDownload(t, actor, nodeId, versionId));
    // Un interblocage (40P01) tuerait l'une des deux : l'enregistrement doit passer.
    expect(result.save).toEqual({ status: 'fulfilled', value: undefined });
    expect(result.request.status).toBe('rejected');
    const reason: unknown = (result.request as PromiseRejectedResult).reason;
    expect(String(reason)).not.toMatch(/40P01/);
    expect(reason).toBeInstanceOf(NotFoundError);
  });
});
