import { DRIVE_MIGRATIONS_DIR } from '@newgate/module-drive';
import { createModuleDatabase, scanRole } from '@newgate/platform';
import {
  scanPassword,
  startModuleTestDatabase,
  type ModuleTestDatabase,
} from '@newgate/platform/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertScanRole } from '../src/scan-role.ts';

let mdb: ModuleTestDatabase;

beforeAll(async () => {
  mdb = await startModuleTestDatabase({
    modules: [{ module: 'drive', migrationsDir: DRIVE_MIGRATIONS_DIR }],
  });
}, 180_000);
afterAll(async () => {
  await mdb.close();
});

describe('assertScanRole', () => {
  it('accepts a connection made with the scan role of drive', async () => {
    const db = createModuleDatabase({
      module: 'drive',
      connectionString: mdb.env.db.urlFor(scanRole('drive'), scanPassword('drive')),
      poolSize: 1,
    });
    await expect(
      assertScanRole(db, 'drive', 'NEWGATE_WORKER_DATABASE_URL_DRIVE'),
    ).resolves.toBeUndefined();
    await db.close();
  });

  it('refuses the API role ng_drive, naming the variable and never the role or the URL', async () => {
    const db = mdb.open('drive');
    const error = await assertScanRole(db, 'drive', 'NEWGATE_WORKER_DATABASE_URL_DRIVE').catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain('NEWGATE_WORKER_DATABASE_URL_DRIVE');
    expect(message).not.toContain('ng_drive');
    expect(message).not.toContain('postgres://');
  });
});
