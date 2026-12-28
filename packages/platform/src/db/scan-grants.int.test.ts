import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MigrationInvariantError, migrateModule } from './migrate.ts';
import { provisionModule } from './provision.ts';
import { startBootstrappedPostgres, type BootstrappedPostgres } from '../testing.ts';
import { tenantIsolationSql } from './rls.ts';

/** Droits par colonne de `ngw_drive` sur `drive.blobs` (D-89) : exactement ceux-ci, rien d'autre. */
const SELECTABLE = [
  'tenant_id',
  'blob_id',
  'size_bytes',
  'sha256',
  'scan_status',
  'scan_seq',
  'scanned_seq',
];
const UPDATABLE = [
  'scan_status',
  'scan_reason',
  'scan_signature',
  'scanned_at',
  'scan_engine',
  'scanned_seq',
  'media_type',
  'media_pixels',
  'locked',
  'macros',
  'read_through',
  'released_at',
  'released_by',
];

const BLOBS = `
create table blobs (
  tenant_id uuid not null,
  blob_id uuid not null,
  size_bytes bigint not null,
  sha256 bytea not null,
  scan_status text not null default 'pending',
  scan_reason text,
  scan_signature text,
  scanned_at timestamptz,
  scan_engine text,
  scan_queued_at timestamptz,
  media_type text,
  media_pixels bigint,
  locked boolean,
  macros boolean,
  read_through boolean not null default false,
  origin text not null default 'upload',
  released_at timestamptz,
  released_by uuid,
  created_by uuid,
  scan_seq bigint not null default 1,
  scanned_seq bigint,
  primary key (tenant_id, blob_id)
);
${tenantIsolationSql('drive.blobs')}
create table nodes (tenant_id uuid not null, node_id uuid not null, primary key (tenant_id, node_id));
${tenantIsolationSql('drive.nodes')}
`;

let env: BootstrappedPostgres;
let owner: pg.Pool;

const opts = {
  module: 'drive',
  password: 'dev-pw-drive-0123456789',
  relayPassword: 'dev-relay-drive-0123456789',
  scanPassword: 'dev-scan-drive-0123456789',
};

beforeAll(async () => {
  env = await startBootstrappedPostgres();
  owner = env.owner;
});

afterAll(async () => {
  await env.close();
});

async function migrate(sql: string): Promise<unknown> {
  const dir = mkdtempSync(join(tmpdir(), 'ng-scan-'));
  try {
    writeFileSync(join(dir, '0001_init.sql'), sql);
    return await migrateModule(owner, { module: 'drive', migrationsDir: dir }).catch(
      (e: unknown) => e,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function columnsWith(privilege: 'SELECT' | 'UPDATE' | 'INSERT'): Promise<string[]> {
  const { rows } = await owner.query<{ column_name: string }>(
    `select a.attname as column_name
       from pg_attribute a
      where a.attrelid = 'drive.blobs'::regclass and a.attnum > 0 and not a.attisdropped
        and has_column_privilege('ngw_drive', a.attrelid, a.attnum, $1)
      order by 1`,
    [privilege],
  );
  return rows.map((r) => r.column_name);
}

describe('droits par colonne de ngw_drive (D-89)', () => {
  it('accorde exactement la liste blanche sur drive.blobs, et rien sur le reste', async () => {
    await provisionModule(owner, opts);
    expect(await migrate(BLOBS)).toEqual({ applied: ['0001_init.sql'] });
    expect(await columnsWith('SELECT')).toEqual([...SELECTABLE].sort());
    expect(await columnsWith('UPDATE')).toEqual([...UPDATABLE].sort());
    expect(await columnsWith('INSERT')).toEqual([]);
    const { rows } = await owner.query<{ nodes: boolean; outbox: boolean; blobs: boolean }>(
      `select has_any_column_privilege('ngw_drive', 'drive.nodes', 'select, insert, update, references') as nodes,
              has_any_column_privilege('ngw_drive', 'drive.outbox', 'select, insert, update, references') as outbox,
              has_table_privilege('ngw_drive', 'drive.blobs', 'select, insert, update, delete, truncate, references, trigger') as blobs`,
    );
    expect(rows[0]).toEqual({ nodes: false, outbox: false, blobs: false });
  });

  it('est idempotent et se remet en conformité si un droit a été retiré ou ajouté à la main', async () => {
    await owner.query('revoke select (sha256) on drive.blobs from ngw_drive');
    await owner.query('grant select (created_by) on drive.blobs to ngw_drive');
    // Même sans migration à appliquer, migrateModule remet les droits en ordre.
    await migrate(BLOBS);
    expect(await columnsWith('SELECT')).toEqual([...SELECTABLE].sort());
  });

  it('migre sans erreur si ngw_drive n’existe pas, puis lui donne ses droits quand il est créé', async () => {
    const other = await startBootstrappedPostgres();
    try {
      await provisionModule(other.owner, {
        module: 'drive',
        password: opts.password,
        relayPassword: opts.relayPassword,
      });
      const dir = mkdtempSync(join(tmpdir(), 'ng-scan-'));
      try {
        writeFileSync(join(dir, '0001_init.sql'), BLOBS);
        expect(await migrateModule(other.owner, { module: 'drive', migrationsDir: dir })).toEqual({
          applied: ['0001_init.sql'],
        });
        await provisionModule(other.owner, opts);
        expect(await migrateModule(other.owner, { module: 'drive', migrationsDir: dir })).toEqual({
          applied: [],
        });
        const { rows } = await other.owner.query<{ ok: boolean }>(
          `select has_column_privilege('ngw_drive', 'drive.blobs', 'scan_status', 'update') as ok`,
        );
        expect(rows[0]?.ok).toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    } finally {
      await other.close();
    }
  });
});

describe('contrôle de la liste blanche (tests négatifs)', () => {
  const dynamic = (sql: string): string =>
    `do $do$ begin execute '${sql.replaceAll("'", "''")}'; end $do$;\n`;

  async function fresh(): Promise<pg.Pool> {
    await owner.query('drop schema if exists drive cascade');
    await owner.query(`delete from newgate_admin.migrations where module = 'drive'`);
    await provisionModule(owner, opts);
    return owner;
  }

  it.each([
    [
      'grant select (created_by) on blobs to ngw_drive',
      'privilege: ngw_drive SELECT drive.blobs.created_by',
    ],
    [
      'grant select (origin) on blobs to ngw_drive',
      'privilege: ngw_drive SELECT drive.blobs.origin',
    ],
    [
      'grant update (size_bytes) on blobs to ngw_drive',
      'privilege: ngw_drive UPDATE drive.blobs.size_bytes',
    ],
    [
      'grant update (sha256) on blobs to ngw_drive',
      'privilege: ngw_drive UPDATE drive.blobs.sha256',
    ],
    [
      'grant update (origin) on blobs to ngw_drive',
      'privilege: ngw_drive UPDATE drive.blobs.origin',
    ],
    [
      'grant update (created_by) on blobs to ngw_drive',
      'privilege: ngw_drive UPDATE drive.blobs.created_by',
    ],
    [
      'grant update (scan_seq) on blobs to ngw_drive',
      'privilege: ngw_drive UPDATE drive.blobs.scan_seq',
    ],
    [
      'grant insert (blob_id) on blobs to ngw_drive',
      'privilege: ngw_drive INSERT drive.blobs.blob_id',
    ],
    ['grant select on blobs to ngw_drive', 'privilege: ngw_drive SELECT drive.blobs'],
    ['grant update on blobs to ngw_drive', 'privilege: ngw_drive UPDATE drive.blobs'],
    ['grant delete on blobs to ngw_drive', 'privilege: ngw_drive DELETE drive.blobs'],
    [
      'grant select (node_id) on nodes to ngw_drive',
      'privilege: ngw_drive SELECT drive.nodes.node_id',
    ],
    [
      'grant select (tenant_id) on nodes to ngw_drive',
      'privilege: ngw_drive SELECT drive.nodes.tenant_id',
    ],
    ['grant select on outbox to ngw_drive', 'privilege: ngw_drive SELECT drive.outbox'],
    [
      'grant update (failed_at) on outbox to ngw_drive',
      'privilege: ngw_drive UPDATE drive.outbox.failed_at',
    ],
  ])('refuse « %s »', async (sql, violation) => {
    await fresh();
    const error = await migrate(BLOBS + dynamic(sql));
    expect(error).toBeInstanceOf(MigrationInvariantError);
    expect((error as MigrationInvariantError).violations).toContain(violation);
  });

  it('refuse les mêmes droits pour un autre rôle de module (ng_, ngr_) sur ces colonnes', async () => {
    await fresh();
    const error = await migrate(
      BLOBS + dynamic('grant update (scan_status) on blobs to ngr_drive'),
    );
    expect(error).toBeInstanceOf(MigrationInvariantError);
    expect((error as MigrationInvariantError).violations).toContain(
      'privilege: ngr_drive UPDATE drive.blobs.scan_status',
    );
  });

  it('refuse la liste blanche de drive.blobs pour un ngw_ d’un autre schéma', async () => {
    await owner.query('drop schema if exists other cascade');
    await provisionModule(owner, {
      ...opts,
      module: 'other',
      scanPassword: 'dev-scan-other-0123456789',
    });
    const dir = mkdtempSync(join(tmpdir(), 'ng-scan-'));
    try {
      writeFileSync(
        join(dir, '0001_init.sql'),
        `create table blobs (tenant_id uuid not null, scan_status text);\n${tenantIsolationSql('other.blobs')}\n` +
          dynamic('grant update (scan_status) on blobs to ngw_other'),
      );
      const error = await migrateModule(owner, { module: 'other', migrationsDir: dir }).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(MigrationInvariantError);
      expect((error as MigrationInvariantError).violations).toContain(
        'privilege: ngw_other UPDATE other.blobs.scan_status',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('accepte un droit de la liste blanche accordé par SQL dynamique', async () => {
    await fresh();
    const result = await migrate(BLOBS + dynamic('grant select (sha256) on blobs to ngw_drive'));
    expect(result).toEqual({ applied: ['0001_init.sql'] });
  });
});
