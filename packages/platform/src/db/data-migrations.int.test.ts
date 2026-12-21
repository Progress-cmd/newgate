// Migrations de données (D-93) : une fois par tenant, reprenables, notées dans newgate_admin.data_migrations.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '../ids.ts';
import { startBootstrappedPostgres, type BootstrappedPostgres } from '../testing.ts';
import { runDataMigration } from './data-migrations.ts';
import { parseTenantId } from './tenant.ts';

let env: BootstrappedPostgres;

beforeAll(async () => {
  env = await startBootstrappedPostgres();
});
afterAll(async () => {
  await env.close();
});

const tenants = (n: number) => Array.from({ length: n }, () => parseTenantId(newId()));

describe('runDataMigration', () => {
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

  it('no module role can read or write the table', async () => {
    const { rows } = await env.owner.query(
      `select has_schema_privilege('public', 'newgate_admin', 'USAGE') as usage`,
    );
    expect(rows[0]).toEqual({ usage: false });
  });
});
