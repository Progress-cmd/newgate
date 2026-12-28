// Montage commun des tests qui touchent S3 : Postgres (authz, drive) et SeaweedFS réels.
import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { AUTHZ_MIGRATIONS_DIR, type AuthzApi, createAuthzModule } from '@newgate/module-authz';
import { type Entitlements, PLANS } from '@newgate/module-tenancy';
import { newId, parseTenantId, type ModuleDatabase, type TenantId } from '@newgate/platform';
import { startModuleTestDatabase, type ModuleTestDatabase } from '@newgate/platform/testing';
import { startS3 } from '@newgate/testing';
import {
  type BlobStorage,
  createDriveModule,
  createOfficeModule,
  createS3BlobStorage,
  DRIVE_MIGRATIONS_DIR,
  type DriveActor,
  type DriveApi,
  type DriveDeps,
  type EditableFormats,
  type OfficeApi,
} from '../src/index.ts';

export const MIB = 2 ** 20;
export const BUCKET = 'newgate-test';

export interface DriveFixture {
  mdb: ModuleTestDatabase;
  client: S3Client;
  storage: BlobStorage;
  drive: DriveApi;
  /** Dépendances du module, pour en monter une autre partie. */
  deps: DriveDeps;
  /** `contentUrl` : origine de contenu, sans laquelle il n'y a pas d'aperçu (D-94). */
  makeDrive(maxUploadBytes: number, contentUrl?: string, storage?: BlobStorage): DriveApi;
  /** Édition Office devant un éditeur fictif, qui annonce une page pour tous les formats. */
  makeOffice(opts?: {
    storage?: BlobStorage;
    formats?: EditableFormats;
    db?: ModuleDatabase;
  }): OfficeApi;
  authz: AuthzApi;
  /** Groupes que identity connaît. */
  groups: Set<string>;
  /** Statut des comptes vu par identity (actif par défaut). */
  disabled: Set<string>;
  identity: DriveDeps['identity'];
  /** Change les droits d'usage d'un espace déjà créé. */
  setEntitlements(t: TenantId, overrides: Partial<Entitlements>): void;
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
  const groups = new Set<string>();
  const tenants: TenantId[] = [];
  const authz = createAuthzModule({ db: mdb.open('authz') });

  const db = mdb.open('drive');
  const identity: DriveDeps['identity'] = {
    isActive: (_t, userId) => Promise.resolve(!disabled.has(userId)),
    hasGroup: (_t, groupId) => Promise.resolve(groups.has(groupId)),
  };
  const depsOf = (maxUploadBytes: number): DriveDeps => ({
    db,
    authz,
    tenancy: { getEntitlements: (t) => Promise.resolve(entitlements.get(t) ?? PLANS.free) },
    identity,
    storage,
    maxUploadBytes,
  });
  const makeDrive: DriveFixture['makeDrive'] = (maxUploadBytes, contentUrl, other = storage) =>
    createDriveModule({
      ...depsOf(maxUploadBytes),
      storage: other,
      ...(contentUrl === undefined ? {} : { contentUrl }),
    });
  const makeOffice: DriveFixture['makeOffice'] = (opts = {}) =>
    createOfficeModule({
      ...depsOf(1024 * MIB),
      discovery: { editPath: () => Promise.resolve('/browser/38e5d6ebeb/cool.html') },
      editorUrl: 'https://office.newgate.test',
      wopiUrl: 'http://core.test:3000',
      ...opts,
    });
  const drive = makeDrive(1024 * MIB);

  return {
    mdb,
    client,
    storage,
    drive,
    deps: depsOf(1024 * MIB),
    makeDrive,
    makeOffice,
    authz,
    disabled,
    groups,
    identity,
    tenants,
    setEntitlements(t, overrides) {
      entitlements.set(t, { ...PLANS.free, ...overrides });
    },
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

export type Verdict =
  | { status: 'pending' | 'clean' }
  | { status: 'infected'; signature: string }
  | { status: 'unscannable'; reason: 'encrypted' | 'bomb' | 'limits' | 'too_large' };

/** Contenu courant d'un fichier. */
export async function blobIdOf(f: DriveFixture, t: TenantId, nodeId: string): Promise<string> {
  const { rows } = await f.mdb.env.superuser.query<{ id: string }>(
    'select blob_id::text as id from drive.nodes where tenant_id = $1 and node_id = $2',
    [t, nodeId],
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('fichier introuvable');
  return id;
}

/**
 * Pose le verdict d'un contenu, comme le ferait le gestionnaire d'analyse (le rôle propriétaire n'est pas
 * restreint par le déclencheur) ; efface la libération, comme lui.
 */
export async function setVerdict(
  f: DriveFixture,
  t: TenantId,
  blobId: string,
  v: Verdict,
  { readThrough = true } = {},
): Promise<void> {
  await f.mdb.env.superuser.query(
    `update drive.blobs
        set scan_status = $3, scan_reason = $4, scan_signature = $5,
            scanned_seq = case when $3 = 'pending' then null else scan_seq end,
            media_type = case when $3 = 'clean' then media_type end,
            media_pixels = case when $3 = 'clean' then media_pixels end,
            read_through = $3 = 'clean' and $6,
            released_at = null, released_by = null
      where tenant_id = $1 and blob_id = $2`,
    [
      t,
      blobId,
      v.status,
      'reason' in v ? v.reason : null,
      'signature' in v ? v.signature : null,
      readThrough,
    ],
  );
}

/** Téléverse un fichier puis le déclare sain : pour les tests qui n'éprouvent pas l'analyse. */
export async function uploadClean(
  f: DriveFixture,
  t: TenantId,
  actor: DriveActor,
  parentId: string,
  name: string,
  bytes: Uint8Array,
) {
  const node = await uploadFile(f.drive, t, actor, parentId, name, bytes);
  await setVerdict(f, t, await blobIdOf(f, t, node.nodeId), { status: 'clean' });
  return node;
}
