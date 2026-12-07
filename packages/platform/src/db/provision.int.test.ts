import { startPostgres, type TestPostgres } from '@newgate/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InvalidModuleNameError } from './identifiers.ts';
import { provisionModule } from './provision.ts';

let db: TestPostgres;
let admin: pg.Pool;

beforeAll(async () => {
  db = await startPostgres();
  admin = new pg.Pool({ connectionString: db.adminUrl });
});

afterAll(async () => {
  await admin.end();
  await db.stop();
});

async function asRole<R>(
  role: string,
  password: string,
  fn: (c: pg.Client) => Promise<R>,
): Promise<R> {
  const client = new pg.Client({ connectionString: db.urlFor(role, password) });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

describe('provisionModule', () => {
  it('creates a restricted login role', async () => {
    await provisionModule(admin, { module: 'alpha', password: 'pw-alpha' });
    const { rows } = await admin.query<{
      rolcanlogin: boolean;
      rolbypassrls: boolean;
      rolsuper: boolean;
      rolcreaterole: boolean;
      rolcreatedb: boolean;
    }>(
      `select rolcanlogin, rolbypassrls, rolsuper, rolcreaterole, rolcreatedb
       from pg_roles where rolname = 'ng_alpha'`,
    );
    expect(rows).toEqual([
      {
        rolcanlogin: true,
        rolbypassrls: false,
        rolsuper: false,
        rolcreaterole: false,
        rolcreatedb: false,
      },
    ]);
    const schema = await admin.query(`select 1 from pg_namespace where nspname = 'alpha'`);
    expect(schema.rowCount).toBe(1);
  });

  it('is idempotent', async () => {
    await provisionModule(admin, { module: 'idem', password: 'pw1' });
    await expect(
      provisionModule(admin, { module: 'idem', password: 'pw1' }),
    ).resolves.toBeUndefined();
  });

  it('cannot read another module schema', async () => {
    await provisionModule(admin, { module: 'gamma', password: 'pw-gamma' });
    await provisionModule(admin, { module: 'beta', password: 'pw-beta' });
    await admin.query('create table beta.secrets (v text)');
    await expect(
      asRole('ng_gamma', 'pw-gamma', (c) => c.query('select * from beta.secrets')),
    ).rejects.toThrow(/permission denied/);
  });

  it('can use tables created later in its schema', async () => {
    await provisionModule(admin, { module: 'delta', password: 'pw-delta' });
    await admin.query('create table delta.items (id int)');
    const rows = await asRole('ng_delta', 'pw-delta', async (c) => {
      await c.query('insert into delta.items values (1)');
      return (await c.query<{ id: number }>('select id from delta.items')).rows;
    });
    expect(rows).toEqual([{ id: 1 }]);
  });

  it('cannot run DDL', async () => {
    await provisionModule(admin, { module: 'epsilon', password: 'pw-eps' });
    await expect(
      asRole('ng_epsilon', 'pw-eps', (c) => c.query('create table epsilon.x (id int)')),
    ).rejects.toThrow(/permission denied/);
  });

  it('rejects invalid module names before any SQL', async () => {
    await expect(
      provisionModule(admin, { module: 'x; drop schema public', password: 'pw' }),
    ).rejects.toThrow(InvalidModuleNameError);
    const { rowCount } = await admin.query(`select 1 from pg_namespace where nspname like 'x%'`);
    expect(rowCount).toBe(0);
  });

  it('cannot create temporary objects', async () => {
    await provisionModule(admin, { module: 'zeta', password: 'pw-zeta' });
    await expect(
      asRole('ng_zeta', 'pw-zeta', (c) => c.query('create temp table t (i int)')),
    ).rejects.toThrow(/permission denied/);
  });

  it('cannot call set_config', async () => {
    await provisionModule(admin, { module: 'eta', password: 'pw-eta' });
    await expect(
      asRole('ng_eta', 'pw-eta', (c) => c.query(`select set_config('app.tenant_id', 'x', true)`)),
    ).rejects.toThrow(/permission denied/);
  });
});
