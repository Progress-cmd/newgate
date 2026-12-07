import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseTenantId } from './db/tenant.ts';
import { newId } from './ids.ts';
import { startModuleTestDatabase, type ModuleTestDatabase } from './testing.ts';

let mdb: ModuleTestDatabase;

beforeAll(async () => {
  mdb = await startModuleTestDatabase({
    modules: [
      {
        module: 'tst_a',
        migrationsDir: join(import.meta.dirname, 'db', '__fixtures__', 'migrations-ok'),
      },
    ],
  });
});

afterAll(async () => {
  await mdb.close();
});

describe('startModuleTestDatabase', () => {
  it('provisions, migrates and opens each module with its own role', async () => {
    const db = mdb.open('tst_a');
    const rows = await db.withTenant(parseTenantId(newId()), async (tx) => {
      return (await tx.execute(sql`select current_user as who, to_regclass('tst_a.items') as t`))
        .rows;
    });
    expect(rows).toEqual([{ who: 'ng_tst_a', t: 'tst_a.items' }]);
  });

  it('refuses a module it did not set up', () => {
    expect(() => mdb.open('unknown')).toThrow(/unknown/);
  });
});
