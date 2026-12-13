import { randomBytes } from 'node:crypto';
import { type ModuleDatabase, newId, type TenantId } from '@newgate/platform';
import { assertRlsCoverage } from '@newgate/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as uploads from '../src/infra/uploads.ts';
import { MAX_VERSIONS, releaseBlobs, replaceContent } from '../src/infra/versions.ts';
import { type DriveFixture, startDriveFixture, uploadFile } from './support.ts';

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
    await uploads.insertBlob(tx, t, { blobId, sizeBytes: size, sha256: randomBytes(32) });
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
      `select payload from drive.outbox where tenant_id = $1`,
      [t],
    );
    expect(events.flatMap((e) => e.payload.blobIds).sort()).toEqual([old, blobId].sort());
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
