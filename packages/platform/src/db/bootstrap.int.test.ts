import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrapDatabase } from './bootstrap.ts';
import { migrateModule } from './migrate.ts';
import { provisionModule } from './provision.ts';
import { tenantIsolationSql } from './rls.ts';
import {
  BACKUP_PASSWORD,
  OWNER_PASSWORD,
  startBootstrappedPostgres,
  type BootstrappedPostgres,
} from '../testing.ts';

const fixtures = join(import.meta.dirname, '__fixtures__');
let env: BootstrappedPostgres;

beforeAll(async () => {
  env = await startBootstrappedPostgres();
});

afterAll(async () => {
  await env.close();
});

async function asRole<R>(
  role: string,
  password: string,
  fn: (c: pg.Client) => Promise<R>,
): Promise<R> {
  const client = new pg.Client({ connectionString: env.db.urlFor(role, password) });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

describe('bootstrapDatabase', () => {
  it('owner is neither superuser nor bypassrls', async () => {
    const { rows } = await env.superuser.query<{
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcreaterole: boolean;
      owns_db: boolean;
    }>(
      `select r.rolsuper, r.rolbypassrls, r.rolcreaterole,
              (select d.datdba = r.oid from pg_database d where d.datname = current_database()) as owns_db
         from pg_roles r where r.rolname = 'newgate_owner'`,
    );
    expect(rows).toEqual([
      { rolsuper: false, rolbypassrls: false, rolcreaterole: true, owns_db: true },
    ]);
  });

  it('owner can provision and migrate a module', async () => {
    await provisionModule(env.owner, {
      module: 'boot_a',
      password: 'dev-boot-a-password',
      relayPassword: 'dev-relay-boot_a-0123456789',
    });
    const { applied } = await migrateModule(env.owner, {
      module: 'boot_a',
      migrationsDir: join(fixtures, 'migrations-ok'),
    });
    expect(applied).toEqual(['0001_init.sql', '0002_more.sql']);
  });

  it('module role still cannot call set_config nor create temp tables', async () => {
    await provisionModule(env.owner, {
      module: 'boot_b',
      password: 'dev-boot-b-password',
      relayPassword: 'dev-relay-boot_b-0123456789',
    });
    await expect(
      asRole('ng_boot_b', 'dev-boot-b-password', (c) =>
        c.query(`select set_config('app.tenant_id', 'x', true)`),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asRole('ng_boot_b', 'dev-boot-b-password', (c) => c.query('create temp table t (i int)')),
    ).rejects.toThrow(/permission denied/);
  });

  it('backup role reads every tenant but cannot write', async () => {
    await provisionModule(env.owner, {
      module: 'boot_c',
      password: 'dev-boot-c-password',
      relayPassword: 'dev-relay-boot_c-0123456789',
    });
    await env.owner.query(
      `create table boot_c.notes (tenant_id uuid not null, body text);
       ${tenantIsolationSql('boot_c.notes')}`,
    );
    await env.superuser.query(
      `insert into boot_c.notes values (gen_random_uuid(), 'a'), (gen_random_uuid(), 'b')`,
    );
    const rows = await asRole('newgate_backup', BACKUP_PASSWORD, async (c) => {
      return (await c.query<{ n: number }>('select count(*)::int as n from boot_c.notes')).rows;
    });
    expect(rows).toEqual([{ n: 2 }]);
    await expect(
      asRole('newgate_backup', BACKUP_PASSWORD, (c) =>
        c.query(`insert into boot_c.notes values (gen_random_uuid(), 'x')`),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('is idempotent and does not reopen privileges', async () => {
    await bootstrapDatabase(env.superuser, {
      ownerPassword: OWNER_PASSWORD,
      backupPassword: BACKUP_PASSWORD,
    });
    const { rows } = await env.superuser.query<{ set_config: boolean; temp: boolean }>(
      `select has_function_privilege('public', 'pg_catalog.set_config(text,text,boolean)', 'execute') as set_config,
              has_database_privilege('public', current_database(), 'temporary') as temp`,
    );
    expect(rows).toEqual([{ set_config: false, temp: false }]);
  });

  it('never sends a role password in clear', async () => {
    const texts: string[] = [];
    const real = new pg.Pool({ connectionString: env.ownerUrl, max: 1 });
    const spy = {
      connect: async () => {
        const client = await real.connect();
        const query = client.query.bind(client) as (...args: unknown[]) => unknown;
        (client as unknown as { query: unknown }).query = (...args: unknown[]) => {
          const first = args[0];
          texts.push(typeof first === 'string' ? first : String((first as { text?: string }).text));
          return query(...args);
        };
        return client;
      },
    } as unknown as pg.Pool;
    try {
      await provisionModule(spy, {
        module: 'boot_d',
        password: 'dev-boot-d-password',
        relayPassword: 'dev-relay-boot_d-0123456789',
      });
    } finally {
      await real.end();
    }
    expect(texts.length).toBeGreaterThan(0);
    for (const t of texts) expect(t).not.toContain('dev-boot-d-password');
    const { rows } = await env.superuser.query<{ rolpassword: string }>(
      `select rolpassword from pg_authid where rolname = 'ng_boot_d'`,
    );
    expect(rows[0]?.rolpassword.startsWith('SCRAM-SHA-256$')).toBe(true);
  });
});
