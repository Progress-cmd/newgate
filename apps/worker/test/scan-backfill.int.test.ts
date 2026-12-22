// Le rattrapage de l'analyse n'affame pas le reste (D-89, D-93) : vrai worker à voies, vrai gestionnaire d'analyse,
// faux scanner et faux stockage. Un dépôt et un effacement publiés après le rattrapage passent avant lui.
import { createHash } from 'node:crypto';
import {
  BLOB_STORED,
  BLOBS_DISCARDED,
  createDriveScanAdmin,
  createDriveScanHandlers,
  DRIVE_MIGRATIONS_DIR,
  type BlobStorage,
  type Scanner,
} from '@newgate/module-drive';
import {
  createLogger,
  createModuleDatabase,
  newId,
  parseTenantId,
  publishEvent,
  scanRole,
} from '@newgate/platform';
import {
  scanPassword,
  startModuleTestDatabase,
  type ModuleTestDatabase,
} from '@newgate/platform/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHandlers } from '../src/handlers.ts';
import { createWorker } from '../src/worker.ts';

const CONTENT = Buffer.from('hello');
const SHA256 = createHash('sha256').update(CONTENT).digest();

let mdb: ModuleTestDatabase;

beforeAll(async () => {
  mdb = await startModuleTestDatabase({
    modules: [{ module: 'drive', migrationsDir: DRIVE_MIGRATIONS_DIR }],
  });
}, 120_000);
afterAll(async () => {
  await mdb.close();
});

const q = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> =>
  (await mdb.env.superuser.query(sql, params)).rows as T[];

/** Tous les contenus ont les mêmes octets : un stockage et un scanner fictifs suffisent. */
const storage: BlobStorage = {
  put: () => Promise.reject(new Error('inutilisé')),
  get: () =>
    Promise.resolve({
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(CONTENT));
          controller.close();
        },
      }),
      size: CONTENT.length,
    }),
  delete: () => Promise.resolve(),
  abortUploads: () => Promise.resolve(),
};
const scanner: Scanner = {
  async scan(body) {
    const reader = body.getReader();
    while (!(await reader.read()).done) continue;
    return { kind: 'ok' };
  },
  version: () => Promise.resolve('ClamAV test/1/2026-12-21'),
};

describe('rattrapage et voies du worker', () => {
  it('un dépôt et un effacement publiés après le rattrapage sont traités avant son dernier contenu', async () => {
    const t = parseTenantId(newId());
    const logger = createLogger({ name: 'backfill-test', level: 'silent' });
    const drive = mdb.open('drive');
    const rows = await q<{ blob_id: string }>(
      `insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256)
       select $1, gen_random_uuid(), $2, $3 from generate_series(1, 20) returning blob_id::text`,
      [t, CONTENT.length, SHA256],
    );
    expect(await createDriveScanAdmin({ db: drive }).backfill(t)).toBe(20);

    // Le dépôt arrive après les 20 événements du rattrapage, avec un effacement.
    const deposit = newId();
    await q(
      `insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256, scan_queued_at)
       values ($1, $2, $3, $4, now())`,
      [t, deposit, CONTENT.length, SHA256],
    );
    await drive.withTenant(t, async (tx) => {
      await publishEvent(tx, 'drive', { type: BLOB_STORED, payload: { blobId: deposit, seq: 1 } });
      await publishEvent(tx, 'drive', { type: BLOBS_DISCARDED, payload: { blobIds: [newId()] } });
    });

    const scanDb = createModuleDatabase({
      module: 'drive',
      connectionString: mdb.env.db.urlFor(scanRole('drive'), scanPassword('drive')),
    });
    try {
      const scan = createDriveScanHandlers({
        db: scanDb,
        storage,
        scanner,
        maxBytes: 1024 ** 3,
        logger,
      });
      const worker = createWorker({
        sources: [{ module: 'drive', relay: mdb.openRelay('drive') }],
        handlers: createHandlers({ storage, scan: scan.handlers }),
        logger,
        lanes: [scan.lane],
      });

      // Un seul passage : la voie d'analyse prend un contenu (le dépôt), la voie par défaut efface.
      await worker.runOnce();
      const [first] = await q<{ scan_status: string }>(
        `select scan_status from drive.blobs where blob_id = $1`,
        [deposit],
      );
      expect(first?.scan_status).toBe('clean');
      const [pending] = await q<{ n: number }>(
        `select count(*)::int as n from drive.blobs where tenant_id = $1 and scan_status = 'pending'`,
        [t],
      );
      expect(pending?.n).toBe(20);
      const [discards] = await q<{ n: number }>(
        `select count(*)::int as n from drive.outbox where type = $1`,
        [BLOBS_DISCARDED],
      );
      expect(discards?.n).toBe(0);

      // Le rattrapage finit ensuite, un contenu par passage.
      for (let i = 0; i < 25; i += 1) await worker.runOnce();
      const [left] = await q<{ n: number }>(
        `select count(*)::int as n from drive.blobs where tenant_id = $1 and scan_status <> 'clean'`,
        [t],
      );
      expect(left?.n).toBe(0);
      const [order] = await q<{ before_last: boolean }>(
        `select (select scanned_at from drive.blobs where blob_id = $1)
              < (select max(scanned_at) from drive.blobs where tenant_id = $2) as before_last`,
        [deposit, t],
      );
      expect(order?.before_last).toBe(true);
      expect(rows).toHaveLength(20);
    } finally {
      await scanDb.close();
    }
  });
});
