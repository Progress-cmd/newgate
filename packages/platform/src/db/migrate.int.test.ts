import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InvalidMigrationNameError, MigrationChecksumError, migrateModule } from './migrate.ts';
import { MigrationLintError } from './migration-lint.ts';
import { provisionModule } from './provision.ts';
import { startBootstrappedPostgres, type BootstrappedPostgres } from './test-support.ts';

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
    await provisionModule(owner, { module: 'mig_a', password: 'dev-pw-0123456789' });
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
    await provisionModule(owner, { module: 'mig_b', password: 'dev-pw-0123456789' });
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
    await provisionModule(owner, { module: 'mig_c', password: 'dev-pw-0123456789' });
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
    await provisionModule(owner, { module: 'mig_d', password: 'dev-pw-d-0123456789' });
    await migrateModule(owner, { module: 'mig_d', migrationsDir: join(fixtures, 'migrations-ok') });
    await provisionModule(owner, { module: 'mig_d', password: 'dev-pw-d-0123456789' });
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
    await provisionModule(owner, { module: 'mig_e', password: 'dev-pw-0123456789' });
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
    await provisionModule(owner, { module: 'mig_f', password: 'dev-pw-0123456789' });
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
});
