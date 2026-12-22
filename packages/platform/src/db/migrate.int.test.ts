import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  InvalidMigrationNameError,
  MigrationChecksumError,
  MigrationInvariantError,
  migrateModule,
} from './migrate.ts';
import { tenantIsolationSql } from './rls.ts';
import { MigrationLintError } from './migration-lint.ts';
import { provisionModule } from './provision.ts';
import { startBootstrappedPostgres, type BootstrappedPostgres } from '../testing.ts';

const fixtures = join(import.meta.dirname, '__fixtures__');
let env: BootstrappedPostgres;
let owner: pg.Pool;

beforeAll(async () => {
  env = await startBootstrappedPostgres();
  owner = env.owner;
});

afterAll(async () => {
  await env.close();
});

describe('migrateModule', () => {
  it('applies migrations in order once', async () => {
    await provisionModule(owner, {
      module: 'mig_a',
      password: 'dev-pw-0123456789',
      relayPassword: 'dev-relay-mig_a-0123456789',
    });
    const dir = join(fixtures, 'migrations-ok');
    expect((await migrateModule(owner, { module: 'mig_a', migrationsDir: dir })).applied).toEqual([
      '0001_init.sql',
      '0002_more.sql',
    ]);
    expect((await migrateModule(owner, { module: 'mig_a', migrationsDir: dir })).applied).toEqual(
      [],
    );
    const cols = await owner.query(
      `select column_name from information_schema.columns
       where table_schema = 'mig_a' and table_name = 'items' order by ordinal_position`,
    );
    expect(cols.rows.map((r: { column_name: string }) => r.column_name)).toEqual(['id', 'label']);
  });

  it('fails on modified migration', async () => {
    await provisionModule(owner, {
      module: 'mig_b',
      password: 'dev-pw-0123456789',
      relayPassword: 'dev-relay-mig_b-0123456789',
    });
    const dir = mkdtempSync(join(tmpdir(), 'ng-mig-'));
    try {
      cpSync(join(fixtures, 'migrations-ok'), dir, { recursive: true });
      await migrateModule(owner, { module: 'mig_b', migrationsDir: dir });
      writeFileSync(join(dir, '0001_init.sql'), 'create table items (id bigint primary key);\n');
      await expect(migrateModule(owner, { module: 'mig_b', migrationsDir: dir })).rejects.toThrow(
        MigrationChecksumError,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rolls back a failing migration', async () => {
    await provisionModule(owner, {
      module: 'mig_c',
      password: 'dev-pw-0123456789',
      relayPassword: 'dev-relay-mig_c-0123456789',
    });
    await expect(
      migrateModule(owner, { module: 'mig_c', migrationsDir: join(fixtures, 'migrations-broken') }),
    ).rejects.toThrow(/division by zero/);
    const applied = await owner.query(
      `select name from newgate_admin.migrations where module = 'mig_c'`,
    );
    expect(applied.rowCount).toBe(0);
    const table = await owner.query(`select to_regclass('mig_c.ok_table') as t`);
    expect(table.rows[0]).toEqual({ t: null });
  });

  it('module role cannot tamper with migration history, even after re-provisioning', async () => {
    await provisionModule(owner, {
      module: 'mig_d',
      password: 'dev-pw-d-0123456789',
      relayPassword: 'dev-relay-mig_d-0123456789',
    });
    await migrateModule(owner, { module: 'mig_d', migrationsDir: join(fixtures, 'migrations-ok') });
    await provisionModule(owner, {
      module: 'mig_d',
      password: 'dev-pw-d-0123456789',
      relayPassword: 'dev-relay-mig_d-0123456789',
    });
    const client = new pg.Client({
      connectionString: env.db.urlFor('ng_mig_d', 'dev-pw-d-0123456789'),
    });
    await client.connect();
    try {
      await expect(
        client.query(
          `insert into newgate_admin.migrations (module, name, checksum) values ('mig_d', '9999_x.sql', 'x')`,
        ),
      ).rejects.toThrow(/permission denied/);
      const own = await client.query(
        `select count(*)::int as n from information_schema.tables where table_schema = 'mig_d' and table_name like '%migration%'`,
      );
      expect(own.rows).toEqual([{ n: 0 }]);
    } finally {
      await client.end();
    }
  });

  it('returns a clean connection when setup fails', async () => {
    const single = new pg.Pool({ connectionString: env.ownerUrl, max: 1 });
    try {
      await expect(
        migrateModule(single, {
          module: 'never_provisioned',
          migrationsDir: join(fixtures, 'migrations-ok'),
        }),
      ).rejects.toThrow(/schema "never_provisioned" does not exist/);
      await expect(single.query('select 1 as ok')).resolves.toMatchObject({ rows: [{ ok: 1 }] });
    } finally {
      await single.end();
    }
  });

  it('refuses misnamed migration files instead of skipping them', async () => {
    await provisionModule(owner, {
      module: 'mig_e',
      password: 'dev-pw-0123456789',
      relayPassword: 'dev-relay-mig_e-0123456789',
    });
    const dir = mkdtempSync(join(tmpdir(), 'ng-mig-'));
    try {
      cpSync(join(fixtures, 'migrations-ok'), dir, { recursive: true });
      writeFileSync(join(dir, '0003_Add-Policy.sql'), 'select 1;\n');
      await expect(migrateModule(owner, { module: 'mig_e', migrationsDir: dir })).rejects.toThrow(
        InvalidMigrationNameError,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('refuses a migration that weakens RLS before applying anything', async () => {
    await provisionModule(owner, {
      module: 'mig_f',
      password: 'dev-pw-0123456789',
      relayPassword: 'dev-relay-mig_f-0123456789',
    });
    const dir = mkdtempSync(join(tmpdir(), 'ng-mig-'));
    try {
      writeFileSync(join(dir, '0001_ok.sql'), 'create table notes (id int);\n');
      writeFileSync(join(dir, '0002_bad.sql'), 'alter table notes disable row level security;\n');
      const error: unknown = await migrateModule(owner, {
        module: 'mig_f',
        migrationsDir: dir,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(MigrationLintError);
      expect((error as MigrationLintError).issues).toEqual([
        { file: '0002_bad.sql', rule: 'rls-weakening', line: 1 },
      ]);
      const table = await owner.query(`select to_regclass('mig_f.notes') as t`);
      expect(table.rows[0]).toEqual({ t: null });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  describe('checks the real database state after each migration', () => {
    async function migrateSql(module: string, sql: string): Promise<unknown> {
      await provisionModule(owner, {
        module,
        password: 'dev-pw-0123456789',
        relayPassword: 'dev-relay-pw-0123456789',
        scanPassword: 'dev-scan-pw-0123456789',
      });
      const dir = mkdtempSync(join(tmpdir(), 'ng-mig-'));
      try {
        writeFileSync(join(dir, '0001_init.sql'), sql);
        return await migrateModule(owner, { module, migrationsDir: dir }).catch((e: unknown) => e);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    const tenantTable = (module: string): string =>
      `create table notes (tenant_id uuid not null, body text);\n${tenantIsolationSql(`${module}.notes`)}\n`;
    const dynamic = (sql: string): string =>
      `do $do$ begin execute '${sql.replaceAll("'", "''")}'; end $do$;\n`;

    it.each([
      ['inv_a', 'alter table notes no force row level security', 'rls-not-forced: inv_a.notes'],
      ['inv_b', 'create policy open on notes using (true)', 'permissive-policy: inv_b.notes.open'],
      [
        'inv_c',
        'drop policy tenant_isolation on notes; create policy tenant_isolation on notes using (true)',
        'tenant-policy-altered: inv_c.notes',
      ],
      [
        'inv_d',
        'create function f() returns int language sql security definer as $f$ select 1 $f$',
        'security-definer: inv_d.f',
      ],
      ['inv_e', 'create view v as select 1 as one', 'view-without-security-invoker: inv_e.v'],
      ['inv_f', 'grant ng_inv_f to ng_mig_a', 'role-membership: ng_inv_f → ng_mig_a'],
      ['inv_h', 'grant ng_inv_h to newgate_backup', 'role-membership: ng_inv_h → newgate_backup'],
      ['inv_i', 'grant ngr_inv_i to newgate_backup', 'role-membership: ngr_inv_i → newgate_backup'],
      [
        'inv_j',
        'grant usage on schema mig_a to ng_inv_j',
        'privilege: ng_inv_j USAGE schema mig_a',
      ],
      [
        'inv_k',
        'grant select on mig_a.items to ng_inv_k',
        'privilege: ng_inv_k SELECT mig_a.items',
      ],
      ['inv_l', 'grant select on notes to ngr_inv_l', 'privilege: ngr_inv_l SELECT inv_l.notes'],
      ['inv_m', 'grant select on outbox to ng_inv_m', 'privilege: ng_inv_m SELECT inv_m.outbox'],
      [
        'inv_n',
        'grant update (body) on notes to ngr_inv_n',
        'privilege: ngr_inv_n UPDATE inv_n.notes.body',
      ],
      ['inv_o', 'grant truncate on notes to ng_inv_o', 'privilege: ng_inv_o TRUNCATE inv_o.notes'],
      [
        'inv_p',
        'grant create on schema inv_p to ng_inv_p',
        'privilege: ng_inv_p CREATE schema inv_p',
      ],
      [
        'inv_q',
        'create function f() returns int language sql as $f$ select 1 $f$; grant execute on function f() to ngr_inv_q',
        'privilege: ngr_inv_q EXECUTE inv_q.f',
      ],
      // Rôle d'analyse (D-89) : hors la liste blanche de scan-grants.ts (drive.blobs), aucun droit.
      ['inv_r', 'grant select on notes to ngw_inv_r', 'privilege: ngw_inv_r SELECT inv_r.notes'],
      [
        'inv_s',
        'grant select (body) on notes to ngw_inv_s',
        'privilege: ngw_inv_s SELECT inv_s.notes.body',
      ],
      ['inv_t', 'grant select on outbox to ngw_inv_t', 'privilege: ngw_inv_t SELECT inv_t.outbox'],
      [
        'inv_u',
        'grant usage on schema mig_a to ngw_inv_u',
        'privilege: ngw_inv_u USAGE schema mig_a',
      ],
      [
        'inv_v',
        'create function f() returns int language sql as $f$ select 1 $f$; grant execute on function f() to ngw_inv_v',
        'privilege: ngw_inv_v EXECUTE inv_v.f',
      ],
      ['inv_w', 'grant ngw_inv_w to newgate_backup', 'role-membership: ngw_inv_w → newgate_backup'],
      [
        'inv_x',
        'grant create on schema inv_x to ngw_inv_x',
        'privilege: ngw_inv_x CREATE schema inv_x',
      ],
      // File des échecs (D-91) : ni le module ni le relais ne touchent plus que leurs colonnes.
      [
        'inv_y',
        'grant update (failed_at) on outbox to ng_inv_y',
        'privilege: ng_inv_y UPDATE inv_y.outbox.failed_at',
      ],
      [
        'inv_z',
        'grant update (type) on outbox to ngr_inv_z',
        'privilege: ngr_inv_z UPDATE inv_z.outbox.type',
      ],
      [
        'inv_aa',
        'grant insert (failed_at) on outbox to ng_inv_aa',
        'privilege: ng_inv_aa INSERT inv_aa.outbox.failed_at',
      ],
      [
        'inv_ab',
        'grant insert on outbox to ng_inv_ab',
        'privilege: ng_inv_ab INSERT inv_ab.outbox',
      ],
    ])('refuses dynamic SQL that breaks isolation (%s)', async (module, sql, violation) => {
      const error = await migrateSql(module, tenantTable(module) + dynamic(sql));
      expect(error).toBeInstanceOf(MigrationInvariantError);
      expect((error as MigrationInvariantError).violations).toContain(violation);
      const table = await owner.query(`select to_regclass($1) as t`, [`${module}.notes`]);
      expect(table.rows[0]).toEqual({ t: null });
    });

    it('refuses rewrite rules', async () => {
      const error = await migrateSql(
        'inv_g',
        `${tenantTable('inv_g')}create rule r as on insert to notes do instead nothing;\n`,
      );
      expect((error as MigrationInvariantError).violations).toContain('rule: inv_g.notes.r');
    });

    it('accepts tenant tables, invoker views and ordinary functions', async () => {
      const result = await migrateSql(
        'inv_ok',
        `${tenantTable('inv_ok')}create view v with (security_invoker = true) as select body from notes;\n` +
          'create function f() returns int language sql as $f$ select 1 $f$;\n',
      );
      expect(result).toEqual({ applied: ['0001_init.sql'] });
    });
  });
});
