import { randomBytes } from 'node:crypto';
import { HeadObjectCommand } from '@aws-sdk/client-s3';
import { newId, type OutboxEvent, type OutboxRelay, type TenantId } from '@newgate/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BLOBS_DISCARDED,
  blobKey,
  type BlobStorage,
  createDriveHandlers,
  DISCARD_DELAY_SECONDS,
  type DriveActor,
} from '../src/index.ts';
import { discardLater } from '../src/application/access.ts';
import { BUCKET, type DriveFixture, startDriveFixture, uploadFile } from './support.ts';

let f: DriveFixture;
let relay: OutboxRelay;

beforeAll(async () => {
  f = await startDriveFixture();
  relay = f.mdb.openRelay('drive');
});

afterAll(async () => {
  await f.close();
});

/** Événements d'effacement publiés, retirés de l'outbox (ils sont différés de 48 h : `claim` ne les voit pas). */
async function drainDiscards(): Promise<(OutboxEvent & { delaySeconds: number })[]> {
  const { rows } = await f.mdb.env.superuser.query<{
    id: string;
    tenant_id: string;
    payload: unknown;
    created_at: Date;
    delay: number;
  }>(
    `delete from drive.outbox where type = $1
     returning id, tenant_id, payload, created_at, extract(epoch from available_at - now())::float8 as delay`,
    [BLOBS_DISCARDED],
  );
  return rows.map((r) => ({
    id: r.id,
    tenantId: r.tenant_id,
    type: BLOBS_DISCARDED,
    payload: r.payload,
    createdAt: r.created_at.toISOString(),
    attempts: 0,
    delaySeconds: r.delay,
  }));
}

async function exists(t: TenantId, blobId: string): Promise<boolean> {
  try {
    await f.client.send(new HeadObjectCommand({ Bucket: BUCKET, Key: blobKey(t, blobId) }));
    return true;
  } catch {
    return false;
  }
}

async function blobOf(nodeId: string): Promise<string> {
  const { rows } = await f.mdb.env.superuser.query<{ b: string }>(
    `select blob_id::text as b from drive.nodes where node_id = $1`,
    [nodeId],
  );
  return rows[0]?.b ?? '';
}

async function count(table: string, t: TenantId): Promise<number> {
  const { rows } = await f.mdb.env.superuser.query<{ n: number }>(
    `select count(*)::int as n from drive.${table} where tenant_id = $1`,
    [t],
  );
  return rows[0]?.n ?? 0;
}

describe('emptying the trash', () => {
  it('deletes the rows, gives the quota back and publishes the blobs to erase', async () => {
    await drainDiscards();
    const { t, actor, root } = await f.tenant();
    const folder = await f.drive.createFolder(t, actor, root, 'Vieux');
    const inside = await uploadFile(
      f.drive,
      t,
      actor,
      folder.nodeId,
      'dedans.bin',
      randomBytes(10),
    );
    const alone = await uploadFile(f.drive, t, actor, root, 'seul.bin', randomBytes(20));
    const kept = await uploadFile(f.drive, t, actor, root, 'gardé.bin', randomBytes(30));
    await f.drive.issueDownload(t, actor, inside.nodeId);
    const blobs = [await blobOf(inside.nodeId), await blobOf(alone.nodeId)];
    await f.drive.trash(t, actor, folder.nodeId);
    await f.drive.trash(t, actor, alone.nodeId);

    expect(await f.drive.emptyTrash(t, actor)).toEqual({ deleted: 3 });

    expect((await f.drive.listTrash(t, actor, { limit: 10 })).items).toEqual([]);
    expect(await f.drive.getUsage(t)).toMatchObject({ usedBytes: 30, reservedBytes: 0 });
    expect(await count('blobs', t)).toBe(1);
    expect(await count('download_tickets', t)).toBe(0);
    await expect(f.drive.getNode(t, actor, kept.nodeId)).resolves.toMatchObject({
      name: 'gardé.bin',
    });
    const events = await drainDiscards();
    expect(events.map((e) => [e.tenantId, e.payload])).toEqual([
      [t, { blobIds: expect.arrayContaining(blobs) as unknown }],
    ]);
    expect((events[0]?.payload as { blobIds: string[] }).blobIds).toHaveLength(2);
    // Les objets restent 48 h : la copie de la veille doit pouvoir les retrouver (D-92).
    expect(events[0]?.delaySeconds).toBeGreaterThan(DISCARD_DELAY_SECONDS - 60);
    expect(await exists(t, blobs[0] ?? '')).toBe(true);
  });

  it('keeps the erasure 48 h away, so that the worker cannot claim it today', async () => {
    const { t, actor, root } = await f.tenant();
    const file = await uploadFile(f.drive, t, actor, root, 'demain.bin', randomBytes(5));
    await f.drive.trash(t, actor, file.nodeId);
    await f.drive.emptyTrash(t, actor);
    expect(DISCARD_DELAY_SECONDS).toBe(172_800);
    const claimed = (await relay.claim(500, 30)).filter(
      (e) => e.tenantId === t && e.type === BLOBS_DISCARDED,
    );
    expect(claimed).toEqual([]);
    await drainDiscards();
  });

  it('delays the erasure of an expired upload session by 48 h', async () => {
    await drainDiscards();
    const { t, actor, root } = await f.tenant();
    await f.drive.startUpload(t, actor, { parentId: root, name: 'old.bin', sizeBytes: 10 });
    await f.mdb.env.superuser.query(
      `update drive.uploads set status = 'receiving', expires_at = now() - interval '1 second' where tenant_id = $1`,
      [t],
    );
    await f.drive.startUpload(t, actor, { parentId: root, name: 'new.bin', sizeBytes: 10 });
    const events = await drainDiscards();
    expect(events).toHaveLength(1);
    expect(events[0]?.delaySeconds).toBeGreaterThan(DISCARD_DELAY_SECONDS - 60);
  });

  it('delays the erasure of a content dropped by the 31st version', async () => {
    await drainDiscards();
    const { t } = await f.tenant();
    await f.mdb.open('drive').withTenant(t, (tx) => discardLater(tx, [newId()]));
    const [event] = await drainDiscards();
    expect(event?.delaySeconds).toBeGreaterThan(DISCARD_DELAY_SECONDS - 60);
  });

  it('frees the sessions that were uploading into a trashed folder', async () => {
    const { t, actor, root } = await f.tenant();
    const folder = await f.drive.createFolder(t, actor, root, 'Cible');
    await f.drive.startUpload(t, actor, { parentId: folder.nodeId, name: 'a.bin', sizeBytes: 99 });
    await f.drive.trash(t, actor, folder.nodeId);
    await f.drive.emptyTrash(t, actor);
    expect(await f.drive.getUsage(t)).toMatchObject({ usedBytes: 0, reservedBytes: 0 });
    expect(await count('uploads', t)).toBe(0);
  });

  it("leaves another user's trash alone", async () => {
    const { t, actor, root } = await f.tenant();
    const carol: DriveActor = { userId: newId() };
    const carolRoot = await f.drive.getRoot(t, carol);
    const mine = await f.drive.createFolder(t, actor, root, 'À moi');
    const theirs = await f.drive.createFolder(t, carol, carolRoot.nodeId, 'À Carol');
    await f.drive.trash(t, actor, mine.nodeId);
    await f.drive.trash(t, carol, theirs.nodeId);
    expect(await f.drive.emptyTrash(t, actor)).toEqual({ deleted: 1 });
    expect((await f.drive.listTrash(t, carol, { limit: 10 })).items).toHaveLength(1);
  });
});

describe('emptying a large trash', () => {
  // Plus de 65 535 contenus : au-delà du nombre de paramètres d'une requête Postgres.
  it('empties a trash of 70 000 files in one go', { timeout: 120_000 }, async () => {
    const { t, actor, root } = await f.tenant();
    const folder = await f.drive.createFolder(t, actor, root, 'archive');
    await f.mdb.env.superuser.query(
      `with b as (
         insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256)
         select $1, gen_random_uuid(), 0, sha256(''::bytea) from generate_series(1, 70000)
         returning blob_id)
       insert into drive.nodes (tenant_id, node_id, kind, owner_id, root_id, parent_id, name, name_key, blob_id, size_bytes)
       select $1, gen_random_uuid(), 'file', $2, $3, $4, 'f' || row_number() over (), 'f' || row_number() over (), blob_id, 0
         from b`,
      [t, actor.userId, root, folder.nodeId],
    );
    // Statistiques fraîches : sans elles, selon le moment de l'analyse automatique, le plan de la
    // suppression récursive devient quadratique sur 70 000 lignes toutes neuves.
    await f.mdb.env.superuser.query('analyze drive.nodes');
    await f.drive.trash(t, actor, folder.nodeId);
    expect(await f.drive.emptyTrash(t, actor)).toEqual({ deleted: 70_001 });
    expect(await count('blobs', t)).toBe(0);
  });
});

describe('the drive.blobs.discarded handler', () => {
  it('erases the objects, and does nothing more when replayed', async () => {
    await drainDiscards();
    const { t, actor, root } = await f.tenant();
    const file = await uploadFile(f.drive, t, actor, root, 'efface.bin', randomBytes(10));
    const blobId = await blobOf(file.nodeId);
    await f.drive.trash(t, actor, file.nodeId);
    await f.drive.emptyTrash(t, actor);
    const [event] = await drainDiscards();
    if (event === undefined) throw new Error('événement attendu');
    const [handle] = createDriveHandlers({ storage: f.storage })[BLOBS_DISCARDED] ?? [];
    if (handle === undefined) throw new Error('gestionnaire attendu');
    await handle(event);
    expect(await exists(t, blobId)).toBe(false);
    await expect(handle(event)).resolves.toBeUndefined();
  });

  it('fails while S3 is unavailable, so that the event is retried', async () => {
    const down = () => Promise.reject(new Error('S3 indisponible'));
    const storage: BlobStorage = { put: down, get: down, delete: down, abortUploads: down };
    const [handle] = createDriveHandlers({ storage })[BLOBS_DISCARDED] ?? [];
    const event: OutboxEvent = {
      id: newId(),
      tenantId: newId(),
      type: BLOBS_DISCARDED,
      payload: { blobIds: [newId()] },
      createdAt: new Date().toISOString(),
      attempts: 1,
    };
    await expect(handle?.(event)).rejects.toThrow('S3 indisponible');
  });

  it('refuses a malformed payload', async () => {
    const [handle] = createDriveHandlers({ storage: f.storage })[BLOBS_DISCARDED] ?? [];
    const event: OutboxEvent = {
      id: newId(),
      tenantId: newId(),
      type: BLOBS_DISCARDED,
      payload: { blobIds: ['../../autre-tenant'] },
      createdAt: new Date().toISOString(),
      attempts: 1,
    };
    await expect(handle?.(event)).rejects.toThrow();
  });
});
