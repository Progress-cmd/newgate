// admin bootstrap puis admin migrate sur une base vierge : RLS couverte partout, relance sans effet.
import { assertRlsCoverage, startPostgres, type TestPostgres } from '@newgate/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CORE_MIGRATIONS } from '../modules.ts';
import { bootstrapInstance } from './bootstrap.ts';
import { migrateInstance } from './migrate.ts';

let db: TestPostgres;
let superuser: pg.Pool;

const OWNER = 'dev-test-owner-password-0123';
const BACKUP = 'dev-test-backup-password-0123';
const KEYCLOAK = 'dev-test-keycloak-password-0123';
const passwords = (module: string) => ({
  password: `dev-test-ng-${module}-password`,
  relayPassword: `dev-test-ngr-${module}-password`,
});

beforeAll(async () => {
  db = await startPostgres();
  superuser = new pg.Pool({ connectionString: db.adminUrl, max: 1 });
});

afterAll(async () => {
  await superuser.end();
  await db.stop();
});

describe('admin bootstrap and migrate', () => {
  it('prepare a blank database, then do nothing the second time', async () => {
    const opts = {
      superuserUrl: db.adminUrl,
      ownerUrl: db.urlFor('newgate_owner', OWNER),
      backupUrl: db.urlFor('newgate_backup', BACKUP),
      keycloakPassword: KEYCLOAK,
    };
    await bootstrapInstance(opts);
    const first = await migrateInstance({ ownerUrl: opts.ownerUrl, passwords });
    expect(first.map((m) => m.module)).toEqual(CORE_MIGRATIONS.map((m) => m.module));
    expect(first.every((m) => m.applied.length > 0)).toBe(true);
    for (const { module } of CORE_MIGRATIONS) await assertRlsCoverage(superuser, module);

    await bootstrapInstance(opts);
    const again = await migrateInstance({ ownerUrl: opts.ownerUrl, passwords });
    expect(again.every((m) => m.applied.length === 0)).toBe(true);
  });

  it('gives Keycloak its own database and role, closed to others', async () => {
    const url = new URL(db.urlFor('keycloak', KEYCLOAK));
    url.pathname = '/keycloak';
    const keycloak = new pg.Pool({ connectionString: url.toString(), max: 1 });
    try {
      const { rows } = await keycloak.query<{ db: string; owner: string }>(
        `select current_database() as db,
                pg_get_userbyid(datdba) as owner
           from pg_database where datname = current_database()`,
      );
      expect(rows[0]).toEqual({ db: 'keycloak', owner: 'keycloak' });
    } finally {
      await keycloak.end();
    }
    const { rows } = await superuser.query<{ ok: boolean }>(
      "select has_database_privilege('newgate_owner', 'keycloak', 'connect') as ok",
    );
    expect(rows[0]?.ok).toBe(false);
  });
});
