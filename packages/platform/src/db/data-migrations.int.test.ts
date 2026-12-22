// Migrations de données (D-93) : une fois par tenant, reprenables, notées dans newgate_admin.data_migrations.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '../ids.ts';
import pg from 'pg';
import { join } from 'node:path';
import {
  BACKUP_PASSWORD,
  modulePassword,
  relayPassword,
  scanPassword,
  startModuleTestDatabase,
  type ModuleTestDatabase,
} from '../testing.ts';
import { runDataMigration } from './data-migrations.ts';
import { parseTenantId } from './tenant.ts';

let mdb: ModuleTestDatabase;
let env: ModuleTestDatabase['env'];

beforeAll(async () => {
  mdb = await startModuleTestDatabase({
    modules: [
      { module: 'dm_m', migrationsDir: join(import.meta.dirname, '__fixtures__', 'migrations-ok') },
    ],
  });
  env = mdb.env;
});
afterAll(async () => {
  await mdb.close();
});

const tenants = (n: number) => Array.from({ length: n }, () => parseTenantId(newId()));

describe('runDataMigration', () => {
  it('two runs at once handle each tenant once (lock around the schema and the migration)', async () => {
    const other = new pg.Pool({ connectionString: env.ownerUrl, max: 1 });
    const ts = tenants(6);
    const seen: string[] = [];
    const opts = {
      module: 'dm_race',
      name: 'race',
      tenants: ts,
      perTenant: async (t: string) => {
        seen.push(t);
        await new Promise((r) => setTimeout(r, 20));
      },
    };
    try {
      const [a, b] = await Promise.all([
        runDataMigration(env.owner, opts),
        runDataMigration(other, opts),
      ]);
      expect(a.done + b.done).toBe(6);
      expect(a.skipped + b.skipped).toBe(6);
      expect([...seen].sort()).toEqual([...ts].sort());
    } finally {
      await other.end();
    }
  });

  it('runs perTenant once per tenant, records it, and skips recorded tenants on a second pass', async () => {
    const ts = tenants(3);
    const seen: string[] = [];
    const opts = {
      module: 'dm_a',
      name: 'first',
      tenants: ts,
      perTenant: (t: string) => {
        seen.push(t);
        return Promise.resolve();
      },
    };
    expect(await runDataMigration(env.owner, opts)).toEqual({ done: 3, skipped: 0 });
    expect(await runDataMigration(env.owner, opts)).toEqual({ done: 0, skipped: 3 });
    expect(seen).toEqual(ts);
    const { rows } = await env.owner.query(
      `select count(*)::int as n from newgate_admin.data_migrations where module = 'dm_a' and name = 'first'`,
    );
    expect(rows[0]).toEqual({ n: 3 });
  });

  it('an error leaves the failing tenant unrecorded; the retry resumes there', async () => {
    const ts = tenants(3);
    let calls = 0;
    const run = (failAt: number) =>
      runDataMigration(env.owner, {
        module: 'dm_b',
        name: 'resume',
        tenants: ts,
        perTenant: () => {
          calls += 1;
          if (calls === failAt) return Promise.reject(new Error('boom'));
          return Promise.resolve();
        },
      });
    await expect(run(2)).rejects.toThrow('boom');
    expect(await run(0)).toEqual({ done: 2, skipped: 1 });
  });

  it('names are independent per module and per migration', async () => {
    const t = tenants(1);
    const base = { tenants: t, perTenant: () => Promise.resolve() };
    expect(await runDataMigration(env.owner, { module: 'dm_c', name: 'x', ...base })).toEqual({
      done: 1,
      skipped: 0,
    });
    expect(await runDataMigration(env.owner, { module: 'dm_c', name: 'y', ...base })).toEqual({
      done: 1,
      skipped: 0,
    });
    expect(await runDataMigration(env.owner, { module: 'dm_d', name: 'x', ...base })).toEqual({
      done: 1,
      skipped: 0,
    });
  });

  it('module, relay and scan roles can neither read nor write the table; the backup role only reads', async () => {
    const as = async (user: string, password: string, statement: string) => {
      const pool = new pg.Pool({ connectionString: env.db.urlFor(user, password), max: 1 });
      try {
        await pool.query(statement);
      } finally {
        await pool.end();
      }
    };
    const select = 'select * from newgate_admin.data_migrations';
    const insert = `insert into newgate_admin.data_migrations (module, name, tenant_id) values ('x', 'y', gen_random_uuid())`;
    for (const [user, password] of [
      ['ng_dm_m', modulePassword('dm_m')],
      ['ngr_dm_m', relayPassword('dm_m')],
      ['ngw_dm_m', scanPassword('dm_m')],
    ] as const) {
      await expect(as(user, password, select), `${user} select`).rejects.toThrow(
        /permission denied/,
      );
      await expect(as(user, password, insert), `${user} insert`).rejects.toThrow(
        /permission denied/,
      );
    }
    await expect(as('newgate_backup', BACKUP_PASSWORD, select)).resolves.toBeUndefined();
    await expect(as('newgate_backup', BACKUP_PASSWORD, insert)).rejects.toThrow(
      /permission denied/,
    );
  });
});
