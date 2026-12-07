import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startPostgres, type TestPostgres } from '@newgate/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InvalidMigrationNameError, MigrationChecksumError, migrateModule } from './migrate.ts';
import { provisionModule } from './provision.ts';

const fixtures = join(import.meta.dirname, '__fixtures__');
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

describe('migrateModule', () => {
  it('applies migrations in order once', async () => {
    await provisionModule(admin, { module: 'mig_a', password: 'pw' });
    const dir = join(fixtures, 'migrations-ok');
    expect((await migrateModule(admin, { module: 'mig_a', migrationsDir: dir })).applied).toEqual([
      '0001_init.sql',
      '0002_more.sql',
    ]);
    expect((await migrateModule(admin, { module: 'mig_a', migrationsDir: dir })).applied).toEqual(
      [],
    );
    const cols = await admin.query(
      `select column_name from information_schema.columns
       where table_schema = 'mig_a' and table_name = 'items' order by ordinal_position`,
    );
    expect(cols.rows.map((r: { column_name: string }) => r.column_name)).toEqual(['id', 'label']);
  });

  it('fails on modified migration', async () => {
    await provisionModule(admin, { module: 'mig_b', password: 'pw' });
    const dir = mkdtempSync(join(tmpdir(), 'ng-mig-'));
    try {
      cpSync(join(fixtures, 'migrations-ok'), dir, { recursive: true });
      await migrateModule(admin, { module: 'mig_b', migrationsDir: dir });
      writeFileSync(join(dir, '0001_init.sql'), 'create table items (id bigint primary key);\n');
      await expect(migrateModule(admin, { module: 'mig_b', migrationsDir: dir })).rejects.toThrow(
        MigrationChecksumError,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rolls back a failing migration', async () => {
    await provisionModule(admin, { module: 'mig_c', password: 'pw' });
    await expect(
      migrateModule(admin, { module: 'mig_c', migrationsDir: join(fixtures, 'migrations-broken') }),
    ).rejects.toThrow(/division by zero/);
    const applied = await admin.query(
      `select name from newgate_admin.migrations where module = 'mig_c'`,
    );
    expect(applied.rowCount).toBe(0);
    const table = await admin.query(`select to_regclass('mig_c.ok_table') as t`);
    expect(table.rows[0]).toEqual({ t: null });
  });

  it('module role cannot tamper with migration history, even after re-provisioning', async () => {
    await provisionModule(admin, { module: 'mig_d', password: 'pw-d' });
    await migrateModule(admin, { module: 'mig_d', migrationsDir: join(fixtures, 'migrations-ok') });
    await provisionModule(admin, { module: 'mig_d', password: 'pw-d' });
    const client = new pg.Client({ connectionString: db.urlFor('ng_mig_d', 'pw-d') });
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
    const single = new pg.Pool({ connectionString: db.adminUrl, max: 1 });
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
    await provisionModule(admin, { module: 'mig_e', password: 'pw' });
    const dir = mkdtempSync(join(tmpdir(), 'ng-mig-'));
    try {
      cpSync(join(fixtures, 'migrations-ok'), dir, { recursive: true });
      writeFileSync(join(dir, '0003_Add-Policy.sql'), 'select 1;\n');
      await expect(migrateModule(admin, { module: 'mig_e', migrationsDir: dir })).rejects.toThrow(
        InvalidMigrationNameError,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
