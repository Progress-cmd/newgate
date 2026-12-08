// Montage commun des tests qui touchent S3 : Postgres (authz, drive) et SeaweedFS réels.
import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { AUTHZ_MIGRATIONS_DIR, createAuthzModule } from '@newgate/module-authz';
import { type Entitlements, PLANS } from '@newgate/module-tenancy';
import { newId, parseTenantId, type TenantId } from '@newgate/platform';
import { startModuleTestDatabase, type ModuleTestDatabase } from '@newgate/platform/testing';
import { startS3 } from '@newgate/testing';
import {
  type BlobStorage,
  createDriveModule,
  createS3BlobStorage,
  DRIVE_MIGRATIONS_DIR,
  type DriveActor,
  type DriveApi,
} from '../src/index.ts';

export const MIB = 2 ** 20;
export const BUCKET = 'newgate-test';

export interface DriveFixture {
  mdb: ModuleTestDatabase;
  client: S3Client;
  storage: BlobStorage;
  drive: DriveApi;
  makeDrive(maxUploadBytes: number): DriveApi;
  /** Statut des comptes vu par identity (actif par défaut). */
  disabled: Set<string>;
  tenant(overrides?: Partial<Entitlements>): Promise<{
    t: TenantId;
    actor: DriveActor;
    root: string;
  }>;
  tenants: TenantId[];
  close(): Promise<void>;
}

export async function startDriveFixture(): Promise<DriveFixture> {
  const [mdb, s3] = await Promise.all([
    startModuleTestDatabase({
      modules: [
        { module: 'authz', migrationsDir: AUTHZ_MIGRATIONS_DIR },
        { module: 'drive', migrationsDir: DRIVE_MIGRATIONS_DIR },
      ],
    }),
    startS3(),
  ]);
  const client = new S3Client({
    endpoint: s3.endpoint,
    region: s3.region,
    forcePathStyle: true,
    credentials: { accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey },
  });
  await client.send(new CreateBucketCommand({ Bucket: BUCKET }));
  const storage = createS3BlobStorage({
    endpoint: s3.endpoint,
    region: s3.region,
    bucket: BUCKET,
    accessKeyId: s3.accessKeyId,
    secretAccessKey: s3.secretAccessKey,
    partSizeBytes: 5 * MIB,
  });
  const entitlements = new Map<string, Entitlements>();
  const disabled = new Set<string>();
  const tenants: TenantId[] = [];
  const authz = createAuthzModule({ db: mdb.open('authz') });

  const makeDrive = (maxUploadBytes: number): DriveApi =>
    createDriveModule({
      db: mdb.open('drive'),
      authz,
      tenancy: { getEntitlements: (t) => Promise.resolve(entitlements.get(t) ?? PLANS.free) },
      identity: {
        isActive: (_t, userId) => Promise.resolve(!disabled.has(userId)),
      },
      storage,
      maxUploadBytes,
    });
  const drive = makeDrive(1024 * MIB);

  return {
    mdb,
    client,
    storage,
    drive,
    makeDrive,
    disabled,
    tenants,
    async tenant(overrides = {}) {
      const t = parseTenantId(newId());
      tenants.push(t);
      entitlements.set(t, { ...PLANS.free, ...overrides });
      const actor: DriveActor = { userId: newId() };
      const root = await drive.getRoot(t, actor);
      return { t, actor, root: root.nodeId };
    },
    async close() {
      storage.close();
      client.destroy();
      await Promise.all([mdb.close(), s3.stop()]);
    },
  };
}

export function streamOf(bytes: Uint8Array, chunk = 64 * 1024): ReadableStream<Uint8Array> {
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

export async function uploadFile(
  drive: DriveApi,
  t: TenantId,
  actor: DriveActor,
  parentId: string,
  name: string,
  bytes: Uint8Array,
) {
  const { uploadId } = await drive.startUpload(t, actor, {
    parentId,
    name,
    sizeBytes: bytes.length,
  });
  return drive.receiveUpload(t, actor, uploadId, streamOf(bytes));
}

export const readAll = async (body: ReadableStream<Uint8Array> | null): Promise<Buffer> =>
  Buffer.from(await new Response(body).arrayBuffer());
