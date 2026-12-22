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
const STALWART = 'dev-test-stalwart-password-0123';
const passwords = (module: string) => ({
  password: `dev-test-ng-${module}-password`,
  relayPassword: `dev-test-ngr-${module}-password`,
  scanPassword: `dev-test-ngw-${module}-password`,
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
      stalwartPassword: STALWART,
    };
    await bootstrapInstance(opts);
    const first = await migrateInstance({ ownerUrl: opts.ownerUrl, passwords });
    expect(first.map((m) => m.module)).toEqual(CORE_MIGRATIONS.map((m) => m.module));
    expect(first.every((m) => m.applied.length > 0)).toBe(true);
    for (const { module } of CORE_MIGRATIONS) await assertRlsCoverage(superuser, module);
    // Le rôle d'analyse existe pour chaque module, sans aucun droit sur les tables (D-89).
    const scan = await superuser.query<{ rolname: string }>(
      `select rolname from pg_roles where rolname like 'ngw\\_%' order by 1`,
    );
    expect(scan.rows.map((r) => r.rolname)).toEqual(
      CORE_MIGRATIONS.map((m) => `ngw_${m.module}`).sort(),
    );

    await bootstrapInstance(opts);
    const again = await migrateInstance({ ownerUrl: opts.ownerUrl, passwords });
    expect(again.every((m) => m.applied.length === 0)).toBe(true);
  });

  it('upgrades an instance whose outboxes all predate D-91', async () => {
    // État laissé par la version d'avant : droit d'insertion sur toute la table, sans les colonnes de reprise.
    for (const { module } of CORE_MIGRATIONS) {
      await superuser.query(
        `alter table ${module}.outbox drop column available_at, drop column failed_at, drop column last_error`,
      );
      await superuser.query(`revoke all on ${module}.outbox from ng_${module}`);
      await superuser.query(`grant insert on ${module}.outbox to ng_${module}`);
    }
    const ownerUrl = db.urlFor('newgate_owner', OWNER);
    const upgraded = await migrateInstance({ ownerUrl, passwords });
    expect(upgraded.map((m) => m.module)).toEqual(CORE_MIGRATIONS.map((m) => m.module));
    for (const { module } of CORE_MIGRATIONS) await assertRlsCoverage(superuser, module);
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

  it('gives Stalwart its own database and role, closed to the others (D-66)', async () => {
    const url = new URL(db.urlFor('stalwart', STALWART));
    url.pathname = '/stalwart';
    const stalwart = new pg.Pool({ connectionString: url.toString(), max: 1 });
    try {
      const { rows } = await stalwart.query<{ db: string; owner: string; superuser: boolean }>(
        `select current_database() as db,
                pg_get_userbyid(datdba) as owner,
                (select rolsuper from pg_roles where rolname = current_user) as superuser
           from pg_database where datname = current_database()`,
      );
      expect(rows[0]).toEqual({ db: 'stalwart', owner: 'stalwart', superuser: false });
    } finally {
      await stalwart.end();
    }
    // La base de l'application garde CONNECT pour PUBLIC (comme pour Keycloak) : ce sont ses schémas
    // qui sont fermés. Stalwart n'en lit aucun.
    const { rows } = await superuser.query<{ owner: boolean; keycloak: boolean }>(
      `select has_database_privilege('newgate_owner', 'stalwart', 'connect') as owner,
              has_database_privilege('keycloak', 'stalwart', 'connect') as keycloak`,
    );
    expect(rows[0]).toEqual({ owner: false, keycloak: false });
    const app = new URL(db.urlFor('newgate_owner', OWNER)).pathname.slice(1);
    const appDb = new URL(db.adminUrl);
    appDb.pathname = `/${app}`;
    const inApp = new pg.Pool({ connectionString: appDb.toString(), max: 1 });
    try {
      for (const { module } of CORE_MIGRATIONS) {
        const usage = await inApp.query<{ ok: boolean }>(
          'select has_schema_privilege($1, $2, $3) as ok',
          ['stalwart', module, 'usage'],
        );
        expect(usage.rows[0]?.ok, module).toBe(false);
      }
    } finally {
      await inApp.end();
    }
  });
});
