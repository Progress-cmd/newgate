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

describe("provisionModule : rôle d'analyse ngw_<module> (D-89)", () => {
  const opts = {
    module: 'scanr',
    password: 'dev-pw-scanr-0123456789',
    relayPassword: 'dev-relay-scanr-0123456789',
    scanPassword: 'dev-scan-scanr-0123456789',
  };

  async function aclSnapshot(): Promise<string> {
    const { rows } = await owner.query<{ line: string }>(
      `select format('%s|%s|%s', n.nspname, c.relname, coalesce(c.relacl::text, '')) as line
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'scanr'
       union all
       select format('%s|%s|%s', n.nspname, p.proname, coalesce(p.proacl::text, ''))
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'scanr'
       union all
       select format('schema|%s', coalesce(nspacl::text, '')) from pg_namespace where nspname = 'scanr'
       union all
       select format('col|%s|%s|%s', a.attrelid::regclass, a.attname, a.attacl)
         from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'scanr' and a.attacl is not null
       order by 1`,
    );
    return rows.map((r) => r.line).join('\n');
  }

  it('creates a login role with no dangerous attribute and no inheritance', async () => {
    await provisionModule(owner, opts);
    const { rows } = await owner.query(
      `select rolcanlogin, rolinherit, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication
         from pg_roles where rolname = 'ngw_scanr'`,
    );
    expect(rows).toEqual([
      {
        rolcanlogin: true,
        rolinherit: false,
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolreplication: false,
      },
    ]);
    const member = await owner.query(
      `select 1 from pg_auth_members am join pg_roles m on m.oid = am.member
        where m.rolname = 'ngw_scanr'`,
    );
    expect(member.rowCount).toBe(0);
  });

  it('has usage on the schema and nothing else: no table, sequence, routine or outbox', async () => {
    await provisionModule(owner, opts);
    await owner.query(
      'create table scanr.items (tenant_id uuid, id serial primary key, label text)',
    );
    await owner.query('create function scanr.f() returns int language sql as $$ select 1 $$');
    await provisionModule(owner, opts);
    const { rows } = await owner.query<Record<string, boolean>>(
      `select has_schema_privilege('ngw_scanr', 'scanr', 'usage') as usage,
              has_schema_privilege('ngw_scanr', 'scanr', 'create') as schema_create,
              has_table_privilege('ngw_scanr', 'scanr.items', 'select, insert, update, delete, truncate, references, trigger') as items,
              has_any_column_privilege('ngw_scanr', 'scanr.items', 'select, insert, update, references') as items_columns,
              has_table_privilege('ngw_scanr', 'scanr.outbox', 'select, insert, update, delete') as outbox,
              has_any_column_privilege('ngw_scanr', 'scanr.outbox', 'select, insert, update, references') as outbox_columns,
              has_sequence_privilege('ngw_scanr', 'scanr.items_id_seq', 'usage, select, update') as sequence,
              has_function_privilege('ngw_scanr', 'scanr.f()', 'execute') as routine,
              has_database_privilege('ngw_scanr', current_database(), 'create, temporary') as database`,
    );
    expect(rows[0]).toEqual({
      usage: true,
      schema_create: false,
      items: false,
      items_columns: false,
      outbox: false,
      outbox_columns: false,
      sequence: false,
      routine: false,
      database: false,
    });
  });

  it('reads and writes nothing when connected', async () => {
    await provisionModule(owner, opts);
    await owner.query('create table if not exists scanr.items (tenant_id uuid, label text)');
    for (const statement of [
      'select * from scanr.items',
      'select * from scanr.outbox',
      "insert into scanr.items (label) values ('x')",
      'delete from scanr.outbox',
      'select * from newgate_admin.migrations',
    ]) {
      await expect(
        asRole('ngw_scanr', opts.scanPassword, (c) => c.query(statement)),
      ).rejects.toThrow(/permission denied/);
    }
  });

  it('is idempotent: a second provisioning adds nothing to the role', async () => {
    await provisionModule(owner, opts);
    const first = await aclSnapshot();
    await provisionModule(owner, opts);
    expect(await aclSnapshot()).toBe(first);
    // Seul le schéma le mentionne (usage) : ni table, ni colonne, ni séquence, ni routine.
    expect(first.split('\n').filter((line) => line.includes('ngw_scanr'))).toEqual([
      expect.stringMatching(/^schema\|.*ngw_scanr=U\//),
    ]);
  });

  it('refuses a weak scan password', async () => {
    await expect(provisionModule(owner, { ...opts, scanPassword: 'short' })).rejects.toThrow(
      WeakRolePasswordError,
    );
  });

  it('refuses a scan role that gained a dangerous attribute', async () => {
    await provisionModule(owner, opts);
    await env.superuser.query('alter role ngw_scanr bypassrls');
    await expect(provisionModule(owner, opts)).rejects.toThrow(UnsafeModuleRoleError);
    await env.superuser.query('alter role ngw_scanr nobypassrls');
  });

  it('leaves the scan role alone when no scan password is given (instances before D-89)', async () => {
    await provisionModule(owner, {
      module: 'noscan',
      password: 'dev-pw-noscan-0123456789',
      relayPassword: 'dev-relay-noscan-0123456789',
    });
    const { rowCount } = await owner.query(`select 1 from pg_roles where rolname = 'ngw_noscan'`);
    expect(rowCount).toBe(0);
  });
});
