import { createHash, randomBytes } from 'node:crypto';
import {
  CreateBucketCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import { AUTHZ_MIGRATIONS_DIR, createAuthzModule } from '@newgate/module-authz';
import { type Entitlements, PLANS } from '@newgate/module-tenancy';
import { newId, parseTenantId, type TenantId } from '@newgate/platform';
import { startModuleTestDatabase, type ModuleTestDatabase } from '@newgate/platform/testing';
import { startS3, type TestS3 } from '@newgate/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { purgeTrash } from '../src/infra/repository.ts';
import * as uploads from '../src/infra/uploads.ts';
import {
  blobKey,
  type BlobStorage,
  createDriveModule,
  createS3BlobStorage,
  DRIVE_MIGRATIONS_DIR,
  type DriveActor,
  DailyVolumeError,
  type DriveApi,
  DepthLimitError,
  FileTooLargeError,
  NameTakenError,
  NotFoundError,
  QuotaExceededError,
  TooManyNodesError,
  TooManyUploadsError,
  UploadNotPendingError,
  UploadSizeMismatchError,
} from '../src/index.ts';

const MIB = 2 ** 20;
const BUCKET = 'newgate-test';

let mdb: ModuleTestDatabase;
let s3: TestS3;
let client: S3Client;
let storage: BlobStorage;
let drive: DriveApi;
const entitlements = new Map<string, Entitlements>();
const tenants: TenantId[] = [];

function makeDrive(maxUploadBytes: number): DriveApi {
  return createDriveModule({
    db: mdb.open('drive'),
    authz: createAuthzModule({ db: mdb.open('authz') }),
    tenancy: {
      getEntitlements: (t) => Promise.resolve(entitlements.get(t) ?? PLANS.free),
    },
    identity: {
      isActive: () => Promise.resolve(true),
      hasGroup: () => Promise.resolve(false),
    },
    storage,
    maxUploadBytes,
  });
}

beforeAll(async () => {
  [mdb, s3] = await Promise.all([
    startModuleTestDatabase({
      modules: [
        { module: 'authz', migrationsDir: AUTHZ_MIGRATIONS_DIR },
        { module: 'drive', migrationsDir: DRIVE_MIGRATIONS_DIR },
      ],
    }),
    startS3(),
  ]);
  const config = {
    endpoint: s3.endpoint,
    region: s3.region,
    bucket: BUCKET,
    accessKeyId: s3.accessKeyId,
    secretAccessKey: s3.secretAccessKey,
  };
  client = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: true,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
  });
  await client.send(new CreateBucketCommand({ Bucket: BUCKET }));
  storage = createS3BlobStorage({ ...config, partSizeBytes: 5 * MIB });
  drive = makeDrive(1024 * MIB);
});

afterAll(async () => {
  client.destroy();
  await Promise.all([mdb.close(), s3.stop()]);
});

/** Invariant du quota (D-45), vérifié après chaque test pour chaque tenant créé. */
afterEach(async () => {
  for (const t of tenants) {
    const { rows } = await mdb.env.superuser.query(
      `select coalesce(u.used_bytes, 0)::bigint::text as used,
              coalesce(u.reserved_bytes, 0)::bigint::text as reserved,
              (select coalesce(sum(size_bytes), 0) from drive.blobs where tenant_id = $1)::text as blobs,
              (select coalesce(sum(size_bytes), 0) from drive.uploads where tenant_id = $1)::text as uploads,
              u.node_count::int as counted,
              (select count(*)::int from drive.nodes where tenant_id = $1 and kind <> 'root') as nodes
         from (select $1::uuid as tenant_id) t
         left join drive.usage u using (tenant_id)`,
      [t],
    );
    const r = rows[0] as { used: string; reserved: string; blobs: string; uploads: string } & {
      counted: number | null;
      nodes: number;
    };
    // Nul : pas encore compté (tenant d'avant la colonne, ou sans élément).
    expect(r.counted ?? r.nodes).toBe(r.nodes);
    expect(r.used).toBe(r.blobs);
    expect(r.reserved).toBe(r.uploads);
  }
});

/** Un tenant neuf, ses droits d'usage et son utilisatrice. */
async function tenant(overrides: Partial<Entitlements> = {}) {
  const t = parseTenantId(newId());
  tenants.push(t);
  entitlements.set(t, { ...PLANS.free, ...overrides });
  const actor: DriveActor = { userId: newId() };
  const root = await drive.getRoot(t, actor);
  return { t, actor, root: root.nodeId };
}

function streamOf(bytes: Uint8Array, chunk = 64 * 1024): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.subarray(offset, offset + chunk));
      offset += chunk;
    },
  });
}

async function objectsOf(t: TenantId): Promise<string[]> {
  const listed = await client.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: `t/${t}/` }));
  return (listed.Contents ?? []).map((o) => o.Key ?? '');
}

async function pendingMultipart(t: TenantId): Promise<number> {
  const listed = await client.send(
    new ListMultipartUploadsCommand({ Bucket: BUCKET, Prefix: `t/${t}/` }),
  );
  return (listed.Uploads ?? []).length;
}

async function upload(
  d: DriveApi,
  t: TenantId,
  actor: DriveActor,
  parentId: string,
  name: string,
  bytes: Uint8Array,
) {
  const { uploadId } = await d.startUpload(t, actor, { parentId, name, sizeBytes: bytes.length });
  return d.receiveUpload(t, actor, uploadId, streamOf(bytes));
}

describe('drive uploads', () => {
  it('stores the content under t/{tenant}/drive/{blob}, whatever the name', async () => {
    const { t, actor, root } = await tenant();
    const blobId = newId();
    expect(blobKey(t, blobId)).toBe(`t/${t}/drive/${blobId}`);
    const node = await upload(drive, t, actor, root, '..%2F..%2Fevil.txt', randomBytes(10));
    const { rows } = await mdb.env.superuser.query<{ blob: string }>(
      `select blob_id::text as blob from drive.nodes where node_id = $1`,
      [node.nodeId],
    );
    expect(await objectsOf(t)).toEqual([blobKey(t, rows[0]?.blob ?? '')]);
  });

  it('round-trips the content and records its SHA-256', async () => {
    const { t, actor, root } = await tenant();
    const bytes = randomBytes(12 * MIB + 123);
    const node = await upload(drive, t, actor, root, 'gros.bin', bytes);
    expect(node).toMatchObject({ kind: 'file', name: 'gros.bin', sizeBytes: bytes.length });
    const { rows } = await mdb.env.superuser.query<{ sha: string; blob: string }>(
      `select encode(b.sha256, 'hex') as sha, b.blob_id::text as blob
         from drive.nodes n join drive.blobs b using (tenant_id, blob_id)
        where n.node_id = $1`,
      [node.nodeId],
    );
    expect(rows[0]?.sha).toBe(createHash('sha256').update(bytes).digest('hex'));
    const got = await storage.get(blobKey(t, rows[0]?.blob ?? ''));
    expect(got.size).toBe(bytes.length);
    const back = Buffer.from(await new Response(got.body).arrayBuffer());
    expect(back.equals(bytes)).toBe(true);
    expect(await drive.getUsage(t)).toMatchObject({ usedBytes: bytes.length, reservedBytes: 0 });
  });

  it('accepts an empty file', async () => {
    const { t, actor, root } = await tenant();
    const node = await upload(drive, t, actor, root, 'vide.txt', new Uint8Array(0));
    expect(node.sizeBytes).toBe(0);
  });

  it('refuses a file over the entitlement or the deployment cap, before storing anything', async () => {
    const { t, actor, root } = await tenant({ maxFileSizeMb: 1 });
    await expect(
      drive.startUpload(t, actor, { parentId: root, name: 'a.bin', sizeBytes: MIB + 1 }),
    ).rejects.toThrow(FileTooLargeError);
    const { t: t2, actor: a2, root: r2 } = await tenant();
    const capped = makeDrive(1000);
    await expect(
      capped.startUpload(t2, a2, { parentId: r2, name: 'a.bin', sizeBytes: 1001 }),
    ).rejects.toThrow(FileTooLargeError);
    expect([...(await objectsOf(t)), ...(await objectsOf(t2))]).toEqual([]);
  });

  it('aborts a stream longer than announced, leaving nothing behind', async () => {
    const { t, actor, root } = await tenant();
    const { uploadId } = await drive.startUpload(t, actor, {
      parentId: root,
      name: 'long.bin',
      sizeBytes: 6 * MIB,
    });
    await expect(
      drive.receiveUpload(t, actor, uploadId, streamOf(randomBytes(11 * MIB))),
    ).rejects.toThrow(UploadSizeMismatchError);
    expect(await objectsOf(t)).toEqual([]);
    expect(await pendingMultipart(t)).toBe(0);
    expect(await drive.getUsage(t)).toMatchObject({ usedBytes: 0, reservedBytes: 0 });
  });

  it('refuses a stream shorter than announced, leaving nothing behind', async () => {
    const { t, actor, root } = await tenant();
    const { uploadId } = await drive.startUpload(t, actor, {
      parentId: root,
      name: 'court.bin',
      sizeBytes: 100,
    });
    await expect(
      drive.receiveUpload(t, actor, uploadId, streamOf(randomBytes(99))),
    ).rejects.toThrow(UploadSizeMismatchError);
    expect(await objectsOf(t)).toEqual([]);
    expect(await drive.getUsage(t)).toMatchObject({ usedBytes: 0, reservedBytes: 0 });
  });

  it('never exceeds the quota with 20 concurrent reservations', async () => {
    const { t, actor, root } = await tenant({ storageGb: 1, maxFileSizeMb: 200 });
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        drive.startUpload(t, actor, {
          parentId: root,
          name: `f${String(i)}.bin`,
          sizeBytes: 100 * MIB,
        }),
      ),
    );
    const ok = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter((r) => r.status === 'rejected');
    expect(ok).toHaveLength(10);
    for (const r of refused) expect(r.reason).toBeInstanceOf(QuotaExceededError);
    const usage = await drive.getUsage(t);
    expect(usage.usedBytes + usage.reservedBytes).toBeLessThanOrEqual(usage.limitBytes);
    expect(usage.reservedBytes).toBe(10 * 100 * MIB);
  });

  it('releases an expired session at the next reservation', async () => {
    const { t, actor, root } = await tenant();
    await drive.startUpload(t, actor, { parentId: root, name: 'old.bin', sizeBytes: 1000 });
    await mdb.env.superuser.query(
      `update drive.uploads set expires_at = now() - interval '1 second' where tenant_id = $1`,
      [t],
    );
    await drive.startUpload(t, actor, { parentId: root, name: 'new.bin', sizeBytes: 10 });
    expect((await drive.getUsage(t)).reservedBytes).toBe(10);
  });

  it('lets neither another tenant nor another user finalize a session', async () => {
    const { t, actor, root } = await tenant();
    const other = await tenant();
    const carol: DriveActor = { userId: newId() };
    const { uploadId } = await drive.startUpload(t, actor, {
      parentId: root,
      name: 'a.txt',
      sizeBytes: 3,
    });
    await expect(
      drive.receiveUpload(other.t, other.actor, uploadId, streamOf(randomBytes(3))),
    ).rejects.toThrow(NotFoundError);
    await expect(drive.receiveUpload(t, carol, uploadId, streamOf(randomBytes(3)))).rejects.toThrow(
      NotFoundError,
    );
    await expect(drive.cancelUpload(t, carol, uploadId)).rejects.toThrow(NotFoundError);
    await expect(
      drive.receiveUpload(t, actor, uploadId, streamOf(randomBytes(3))),
    ).resolves.toMatchObject({ name: 'a.txt' });
  });

  it('accepts the content of a session only once', async () => {
    const { t, actor, root } = await tenant();
    const { uploadId } = await drive.startUpload(t, actor, {
      parentId: root,
      name: 'once.txt',
      sizeBytes: 3,
    });
    await drive.receiveUpload(t, actor, uploadId, streamOf(randomBytes(3)));
    await expect(drive.receiveUpload(t, actor, uploadId, streamOf(randomBytes(3)))).rejects.toThrow(
      NotFoundError,
    );
    const second = await drive.startUpload(t, actor, {
      parentId: root,
      name: 'twice.txt',
      sizeBytes: 3,
    });
    const slow = new ReadableStream<Uint8Array>({
      async pull(controller) {
        await new Promise((r) => setTimeout(r, 300));
        controller.enqueue(new Uint8Array(3));
        controller.close();
      },
    });
    const first = drive.receiveUpload(t, actor, second.uploadId, slow);
    await new Promise((r) => setTimeout(r, 100));
    await expect(
      drive.receiveUpload(t, actor, second.uploadId, streamOf(randomBytes(3))),
    ).rejects.toThrow(UploadNotPendingError);
    await expect(drive.cancelUpload(t, actor, second.uploadId)).rejects.toThrow(
      UploadNotPendingError,
    );
    await expect(first).resolves.toMatchObject({ name: 'twice.txt' });
  });

  it('keeps the stored content when two PUTs of one session race', async () => {
    const { t, actor, root } = await tenant();
    for (let i = 0; i < 5; i += 1) {
      const bytes = randomBytes(1000);
      const { uploadId } = await drive.startUpload(t, actor, {
        parentId: root,
        name: `course-${String(i)}.bin`,
        sizeBytes: bytes.length,
      });
      const results = await Promise.allSettled([
        drive.receiveUpload(t, actor, uploadId, streamOf(bytes)),
        drive.receiveUpload(t, actor, uploadId, streamOf(bytes)),
      ]);
      const done = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
      expect(done).toHaveLength(1);
      const lost = results.find((r) => r.status === 'rejected');
      expect(lost?.reason).toBeInstanceOf(UploadNotPendingError);
      const { rows } = await mdb.env.superuser.query<{ blob: string }>(
        `select blob_id::text as blob from drive.nodes where node_id = $1`,
        [done[0]?.nodeId ?? ''],
      );
      const got = await storage.get(blobKey(t, rows[0]?.blob ?? ''));
      expect(Buffer.from(await new Response(got.body).arrayBuffer()).equals(bytes)).toBe(true);
    }
  });

  it('refuses a file below a folder at the depth limit (it would be unreachable)', async () => {
    const { t, actor, root } = await tenant();
    const deep = Array.from({ length: 63 }, (_, i) => `n${String(i)}`).join('/');
    const last = (await drive.ensureFolders(t, actor, root, [deep]))[deep] ?? '';
    await expect(
      drive.startUpload(t, actor, { parentId: last, name: 'trop.txt', sizeBytes: 1 }),
    ).rejects.toThrow(DepthLimitError);
  });

  it('cancels a pending session and frees its reservation', async () => {
    const { t, actor, root } = await tenant();
    const { uploadId } = await drive.startUpload(t, actor, {
      parentId: root,
      name: 'annulé.txt',
      sizeBytes: 50,
    });
    await drive.cancelUpload(t, actor, uploadId);
    expect((await drive.getUsage(t)).reservedBytes).toBe(0);
  });

  it('refuses a name taken in the meantime and cleans up', async () => {
    const { t, actor, root } = await tenant();
    const one = await drive.startUpload(t, actor, { parentId: root, name: 'x.txt', sizeBytes: 3 });
    const two = await drive.startUpload(t, actor, { parentId: root, name: 'X.txt', sizeBytes: 3 });
    await drive.receiveUpload(t, actor, one.uploadId, streamOf(randomBytes(3)));
    await expect(
      drive.receiveUpload(t, actor, two.uploadId, streamOf(randomBytes(3))),
    ).rejects.toThrow(NameTakenError);
    expect(await objectsOf(t)).toHaveLength(1);
    await expect(
      drive.startUpload(t, actor, { parentId: root, name: 'x.TXT', sizeBytes: 3 }),
    ).rejects.toThrow(NameTakenError);
  });

  describe('what one person sends in 24 hours (D-119)', () => {
    const start = (t: TenantId, actor: DriveActor, parentId: string, sizeBytes: number) =>
      drive.startUpload(t, actor, { parentId, name: newId(), sizeBytes });
    const kib = (n: number) => ({ uploadGbPerDay: (n * 1024) / 2 ** 30 });

    it('counts what is erased, what is under way, and nothing that was given up', async () => {
      const { t, actor, root } = await tenant(kib(10));
      const node = await upload(drive, t, actor, root, 'a.bin', randomBytes(6 * 1024));
      await drive.trash(t, actor, node.nodeId);
      await drive.emptyTrash(t, actor);
      expect((await drive.getUsage(t)).usedBytes).toBe(0);
      const { uploadId } = await start(t, actor, root, 4 * 1024);
      await expect(start(t, actor, root, 1)).rejects.toThrow(DailyVolumeError);
      await drive.cancelUpload(t, actor, uploadId);
      await start(t, actor, root, 4 * 1024);
    });

    it('is per person, and forgets after 24 hours', async () => {
      const { t, actor, root } = await tenant(kib(10));
      await upload(drive, t, actor, root, 'a.bin', randomBytes(10 * 1024));
      await expect(start(t, actor, root, 1)).rejects.toThrow(DailyVolumeError);
      const bob = { userId: newId() };
      const bobRoot = (await drive.getRoot(t, bob)).nodeId;
      await upload(drive, t, bob, bobRoot, 'b.bin', randomBytes(10 * 1024));
      const rows = async () =>
        (
          await mdb.env.superuser.query<{ n: number }>(
            'select count(*)::int as n from drive.sent_volumes where tenant_id = $1 and user_id = $2',
            [t, actor.userId],
          )
        ).rows[0]?.n;
      await mdb.env.superuser.query(
        `update drive.sent_volumes set hour = hour - interval '25 hours'
          where tenant_id = $1 and user_id = $2`,
        [t, actor.userId],
      );
      await upload(drive, t, actor, root, 'c.bin', randomBytes(10 * 1024));
      // L'ancien volume est effacé, pas seulement ignoré.
      expect(await rows()).toBe(1);
      await expect(start(t, actor, root, 1)).rejects.toThrow(DailyVolumeError);
    });

    it('lets no simultaneous upload go past the limit', async () => {
      const { t, actor, root } = await tenant(kib(10));
      const tries = await Promise.allSettled(
        Array.from({ length: 12 }, () => start(t, actor, root, 2 * 1024)),
      );
      expect(tries.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    });
  });

  describe('how many items an organization holds (D-119)', () => {
    it('refuses one more folder, tree or file, the trash included', async () => {
      const { t, actor, root } = await tenant({ maxNodes: 3 });
      const a = await drive.createFolder(t, actor, root, 'a');
      await drive.ensureFolders(t, actor, root, ['b/c']);
      const refused = [
        () => drive.createFolder(t, actor, root, 'd'),
        () => drive.ensureFolders(t, actor, root, ['b/c/d']),
        () => drive.startUpload(t, actor, { parentId: root, name: 'x', sizeBytes: 0 }),
      ];
      for (const act of refused) await expect(act()).rejects.toThrow(TooManyNodesError);
      // Rien de neuf : des dossiers déjà là ne comptent pas.
      await drive.ensureFolders(t, actor, root, ['b/c']);
      await drive.trash(t, actor, a.nodeId);
      for (const act of refused) await expect(act()).rejects.toThrow(TooManyNodesError);
      await drive.emptyTrash(t, actor);
      await drive.createFolder(t, actor, root, 'd');
      await expect(drive.createFolder(t, actor, root, 'e')).rejects.toThrow(TooManyNodesError);
    });

    it('refuses the file whose place was taken while it was sent, and gives its space back', async () => {
      const { t, actor, root } = await tenant({ maxNodes: 1 });
      const { uploadId } = await drive.startUpload(t, actor, {
        parentId: root,
        name: 'a.bin',
        sizeBytes: 3,
      });
      await drive.createFolder(t, actor, root, 'd');
      await expect(
        drive.receiveUpload(t, actor, uploadId, streamOf(randomBytes(3))),
      ).rejects.toThrow(TooManyNodesError);
      expect(await objectsOf(t)).toEqual([]);
    });

    it('counts what was there before the count existed', async () => {
      const { t, actor, root } = await tenant({ maxNodes: 3 });
      for (const name of ['a', 'b']) await drive.createFolder(t, actor, root, name);
      await mdb.env.superuser.query(
        'update drive.usage set node_count = null where tenant_id = $1',
        [t],
      );
      const made = await Promise.allSettled(
        ['c', 'd', 'e'].map((name) => drive.createFolder(t, actor, root, name)),
      );
      expect(made.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    });

    it.each([
      ['folders only', 0],
      ['a file too', 3],
    ])('counts right while the trash of someone else is emptied: %s', async (_, size) => {
      const { t, actor, root } = await tenant({ maxNodes: 100 });
      const bob = { userId: newId() };
      const bobRoot = (await drive.getRoot(t, bob)).nodeId;
      const box = await drive.createFolder(t, actor, root, 'a');
      if (size > 0) await upload(drive, t, actor, box.nodeId, 'f', randomBytes(size));
      await drive.trash(t, actor, box.nodeId);
      await mdb.env.superuser.query(
        'update drive.usage set node_count = null where tenant_id = $1',
        [t],
      );
      let created: Promise<unknown> = Promise.resolve();
      let settled = false;
      // Comme emptyTrash, tenue ouverte pendant la première création comptée du tenant.
      await mdb.open('drive').withTenant(t, async (tx) => {
        const purged = await purgeTrash(tx, root);
        await uploads.forget(tx, purged.usedBytes);
        await uploads.removeNodes(tx, purged.nodeIds.length);
        created = drive.createFolder(t, bob, bobRoot, 'b').finally(() => {
          settled = true;
        });
        await vi.waitFor(async () => {
          const { rows } = await mdb.env.superuser.query(
            "select 1 from pg_stat_activity where wait_event_type = 'Lock' and query like '%drive.usage%'",
          );
          expect(settled || rows.length > 0).toBe(true);
        });
      });
      await created;
      // Le compteur est comparé aux lignes après chaque test.
    });

    it('stays uncounted when the trash is emptied before anything is created', async () => {
      const { t, actor, root } = await tenant({ maxNodes: 2 });
      const a = await drive.createFolder(t, actor, root, 'a');
      await drive.createFolder(t, actor, root, 'b');
      await mdb.env.superuser.query(
        'update drive.usage set node_count = null where tenant_id = $1',
        [t],
      );
      await drive.trash(t, actor, a.nodeId);
      await drive.emptyTrash(t, actor);
      await drive.createFolder(t, actor, root, 'c');
      await expect(drive.createFolder(t, actor, root, 'd')).rejects.toThrow(TooManyNodesError);
    });
  });

  it('caps the open sessions of a user', async () => {
    const { t, actor, root } = await tenant();
    for (let i = 0; i < 100; i++) {
      await drive.startUpload(t, actor, { parentId: root, name: `s${String(i)}`, sizeBytes: 0 });
    }
    await expect(
      drive.startUpload(t, actor, { parentId: root, name: 'de trop', sizeBytes: 0 }),
    ).rejects.toThrow(TooManyUploadsError);
  });
});
