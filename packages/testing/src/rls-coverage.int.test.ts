import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPostgres, type TestPostgres } from './postgres.ts';
import { assertRlsCoverage } from './rls-coverage.ts';

const POLICY = `using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)`;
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

async function schemaWith(schema: string, ...statements: string[]): Promise<void> {
  await admin.query(`create schema ${schema}`);
  for (const s of statements) await admin.query(s);
}

describe('assertRlsCoverage', () => {
  it('passes on a compliant table', async () => {
    await schemaWith(
      'cov_ok',
      'create table cov_ok.t (tenant_id uuid not null)',
      'alter table cov_ok.t enable row level security',
      'alter table cov_ok.t force row level security',
      `create policy tenant_isolation on cov_ok.t ${POLICY}`,
    );
    await expect(assertRlsCoverage(admin, 'cov_ok')).resolves.toBeUndefined();
  });

  it('fails when RLS is missing', async () => {
    await schemaWith('cov_missing', 'create table cov_missing.t (tenant_id uuid not null)');
    await expect(assertRlsCoverage(admin, 'cov_missing')).rejects.toThrow(/cov_missing\.t/);
  });

  it('fails when RLS is not forced', async () => {
    await schemaWith(
      'cov_unforced',
      'create table cov_unforced.t (tenant_id uuid not null)',
      'alter table cov_unforced.t enable row level security',
      `create policy tenant_isolation on cov_unforced.t ${POLICY}`,
    );
    await expect(assertRlsCoverage(admin, 'cov_unforced')).rejects.toThrow(/cov_unforced\.t/);
  });

  it('fails when no tenant policy exists', async () => {
    await schemaWith(
      'cov_nopolicy',
      'create table cov_nopolicy.t (tenant_id uuid not null)',
      'alter table cov_nopolicy.t enable row level security',
      'alter table cov_nopolicy.t force row level security',
    );
    await expect(assertRlsCoverage(admin, 'cov_nopolicy')).rejects.toThrow(/cov_nopolicy\.t/);
  });

  it('ignores tables without tenant_id', async () => {
    await schemaWith('cov_global', 'create table cov_global.settings (k text)');
    await expect(assertRlsCoverage(admin, 'cov_global')).resolves.toBeUndefined();
  });
});
