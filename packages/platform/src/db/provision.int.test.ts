import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InvalidModuleNameError } from './identifiers.ts';
import { provisionModule, UnsafeModuleRoleError } from './provision.ts';
import { WeakRolePasswordError } from './scram.ts';
import { startBootstrappedPostgres, type BootstrappedPostgres } from '../testing.ts';

let env: BootstrappedPostgres;
let owner: pg.Pool;

beforeAll(async () => {
  env = await startBootstrappedPostgres();
  owner = env.owner;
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

describe('provisionModule', () => {
  it('creates a restricted login role', async () => {
    await provisionModule(owner, {
      module: 'alpha',
      password: 'dev-pw-alpha-0123456789',
      relayPassword: 'dev-relay-alpha-0123456789',
    });
    const { rows } = await owner.query<{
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
    const schema = await owner.query(`select 1 from pg_namespace where nspname = 'alpha'`);
    expect(schema.rowCount).toBe(1);
  });

  it('is idempotent', async () => {
    await provisionModule(owner, {
      module: 'idem',
      password: 'dev-pw1-0123456789',
      relayPassword: 'dev-relay-idem-0123456789',
    });
    await expect(
      provisionModule(owner, {
        module: 'idem',
        password: 'dev-pw1-0123456789',
        relayPassword: 'dev-relay-idem-0123456789',
      }),
    ).resolves.toBeUndefined();
  });

  it('cannot read another module schema', async () => {
    await provisionModule(owner, {
      module: 'gamma',
      password: 'dev-pw-gamma-0123456789',
      relayPassword: 'dev-relay-gamma-0123456789',
    });
    await provisionModule(owner, {
      module: 'beta',
      password: 'dev-pw-beta-0123456789',
      relayPassword: 'dev-relay-beta-0123456789',
    });
    await owner.query('create table beta.secrets (v text)');
    await expect(
      asRole('ng_gamma', 'dev-pw-gamma-0123456789', (c) => c.query('select * from beta.secrets')),
    ).rejects.toThrow(/permission denied/);
  });

  it('can use tables created later in its schema', async () => {
    await provisionModule(owner, {
      module: 'delta',
      password: 'dev-pw-delta-0123456789',
      relayPassword: 'dev-relay-delta-0123456789',
    });
    await owner.query('create table delta.items (id int)');
    const rows = await asRole('ng_delta', 'dev-pw-delta-0123456789', async (c) => {
      await c.query('insert into delta.items values (1)');
      return (await c.query<{ id: number }>('select id from delta.items')).rows;
    });
    expect(rows).toEqual([{ id: 1 }]);
  });

  it('cannot run DDL', async () => {
    await provisionModule(owner, {
      module: 'epsilon',
      password: 'dev-pw-eps-0123456789',
      relayPassword: 'dev-relay-epsilon-0123456789',
    });
    await expect(
      asRole('ng_epsilon', 'dev-pw-eps-0123456789', (c) =>
        c.query('create table epsilon.x (id int)'),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('rejects invalid module names before any SQL', async () => {
    await expect(
      provisionModule(owner, {
        module: 'x; drop schema public',
        password: 'dev-pw-0123456789',
        relayPassword: 'dev-relay-x; drop schema public-0123456789',
      }),
    ).rejects.toThrow(InvalidModuleNameError);
    const { rowCount } = await owner.query(`select 1 from pg_namespace where nspname like 'x%'`);
    expect(rowCount).toBe(0);
  });

  it('cannot create temporary objects', async () => {
    await provisionModule(owner, {
      module: 'zeta',
      password: 'dev-pw-zeta-0123456789',
      relayPassword: 'dev-relay-zeta-0123456789',
    });
    await expect(
      asRole('ng_zeta', 'dev-pw-zeta-0123456789', (c) => c.query('create temp table t (i int)')),
    ).rejects.toThrow(/permission denied/);
  });

  it('rejects a weak password before any SQL', async () => {
    await expect(
      provisionModule(owner, {
        module: 'weak',
        password: 'pw',
        relayPassword: 'dev-relay-weak-0123456789',
      }),
    ).rejects.toThrow(WeakRolePasswordError);
    const { rowCount } = await owner.query(`select 1 from pg_roles where rolname = 'ng_weak'`);
    expect(rowCount).toBe(0);
  });

  it('refuses an existing role with dangerous attributes', async () => {
    await env.superuser.query('create role ng_theta createdb');
    await env.superuser.query('grant ng_theta to newgate_owner with admin option');
    await expect(
      provisionModule(owner, {
        module: 'theta',
        password: 'dev-pw-theta-0123456789',
        relayPassword: 'dev-relay-theta-0123456789',
      }),
    ).rejects.toThrow(UnsafeModuleRoleError);
    const { rowCount } = await owner.query(`select 1 from pg_namespace where nspname = 'theta'`);
    expect(rowCount).toBe(0);
  });

  it('can execute functions created in its schema, before or after provisioning', async () => {
    await provisionModule(owner, {
      module: 'iota',
      password: 'dev-pw-iota-0123456789',
      relayPassword: 'dev-relay-iota-0123456789',
    });
    await owner.query('create function iota.before() returns int language sql as $$ select 1 $$');
    await provisionModule(owner, {
      module: 'iota',
      password: 'dev-pw-iota-0123456789',
      relayPassword: 'dev-relay-iota-0123456789',
    });
    await owner.query('create function iota.after() returns int language sql as $$ select 2 $$');
    const rows = await asRole('ng_iota', 'dev-pw-iota-0123456789', async (c) => {
      return (
        await c.query<{ a: number; b: number }>('select iota.before() as a, iota.after() as b')
      ).rows;
    });
    expect(rows).toEqual([{ a: 1, b: 2 }]);
  });

  it('cannot call set_config', async () => {
    await provisionModule(owner, {
      module: 'eta',
      password: 'dev-pw-eta-0123456789',
      relayPassword: 'dev-relay-eta-0123456789',
    });
    await expect(
      asRole('ng_eta', 'dev-pw-eta-0123456789', (c) =>
        c.query(`select set_config('app.tenant_id', 'x', true)`),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});
