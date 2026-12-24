// admin verify-storage : chaque ligne blobs a son objet S3, de même taille et de même SHA-256.
import {
  blobKey,
  createS3BlobStorage,
  DRIVE_MIGRATIONS_DIR,
  type S3BlobStorage,
} from '@newgate/module-drive';
import { newId } from '@newgate/platform';
import {
  BACKUP_PASSWORD,
  type ModuleTestDatabase,
  startModuleTestDatabase,
} from '@newgate/platform/testing';
import { startS3, type TestS3 } from '@newgate/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyStorage } from './storage.ts';

let mdb: ModuleTestDatabase;
let s3: TestS3;
let storage: S3BlobStorage;
let backup: pg.Pool;

const T1 = newId();
const T2 = newId();

beforeAll(async () => {
  [mdb, s3] = await Promise.all([
    startModuleTestDatabase({
      modules: [{ module: 'drive', migrationsDir: DRIVE_MIGRATIONS_DIR }],
    }),
    startS3(),
  ]);
  storage = createS3BlobStorage({ ...s3, bucket: 'verify' });
  await storage.ensureBucket();
  backup = new pg.Pool({ connectionString: mdb.env.db.urlFor('newgate_backup', BACKUP_PASSWORD) });
});

afterAll(async () => {
  storage.close();
  await backup.end();
  await Promise.all([mdb.close(), s3.stop()]);
});

const bytes = (text: string) => new Blob([text]).stream();

/** Écrit un objet et sa ligne blobs (comme une finalisation de téléversement). */
async function stored(tenantId: string, text: string): Promise<string> {
  const blobId = newId();
  const { sha256 } = await storage.put(blobKey(tenantId, blobId), bytes(text), text.length);
  await mdb.env.superuser.query(
    'insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256) values ($1, $2, $3, $4)',
    [tenantId, blobId, text.length, sha256],
  );
  return blobId;
}

describe('admin verify-storage', () => {
  it('reports nothing for intact contents, then each kind of gap by identifiers', async () => {
    const a = await stored(T1, 'alpha');
    const b = await stored(T1, 'bravo');
    const c = await stored(T2, 'charlie');
    const healthy = await verifyStorage({ backup, storage }, {});
    expect(healthy).toEqual({ checked: 3, issues: [] });

    await storage.delete(blobKey(T1, a));
    await storage.put(blobKey(T1, b), bytes('BRAVO'), 5);
    await storage.put(blobKey(T2, c), bytes('charlie!'), 8);
    const broken = await verifyStorage({ backup, storage }, {});
    expect(broken.checked).toBe(3);
    expect(broken.issues).toEqual(
      expect.arrayContaining([
        { tenantId: T1, blobId: a, problem: 'missing' },
        { tenantId: T1, blobId: b, problem: 'sha256' },
        { tenantId: T2, blobId: c, problem: 'size' },
      ]),
    );
    expect(broken.issues).toHaveLength(3);

    const onlyT2 = await verifyStorage({ backup, storage }, { tenantId: T2 });
    expect(onlyT2).toEqual({ checked: 1, issues: [{ tenantId: T2, blobId: c, problem: 'size' }] });
  });

  it('fails when the bucket is missing, instead of reporting every content as lost', async () => {
    await stored(T1, 'delta');
    const elsewhere = createS3BlobStorage({ ...s3, bucket: 'absent' });
    try {
      await expect(verifyStorage({ backup, storage: elsewhere }, {})).rejects.toThrow();
    } finally {
      elsewhere.close();
    }
  });
});
