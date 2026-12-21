// Aides de test (@newgate/platform/testing), réservées aux tests : Postgres réel via Testcontainers,
// bootstrappé comme en production, puis modules provisionnés et migrés.
import { startPostgres, type TestPostgres } from '@newgate/testing';
import pg from 'pg';
import { bootstrapDatabase } from './db/bootstrap.ts';
import { migrateModule } from './db/migrate.ts';
import { createModuleDatabase, type ModuleDatabase } from './db/module-database.ts';
import { moduleRole, relayRole, scanRole } from './db/identifiers.ts';
import { createOutboxRelay, type OutboxRelay } from './db/outbox.ts';
import { provisionModule } from './db/provision.ts';

export const OWNER_PASSWORD = 'dev-owner-password-0123';
export const BACKUP_PASSWORD = 'dev-backup-password-0123';

export interface BootstrappedPostgres {
  db: TestPostgres;
  /** Superutilisateur : uniquement pour inspecter (il contourne la RLS). */
  superuser: pg.Pool;
  /** newgate_owner : provisioning et migrations, comme en production. */
  owner: pg.Pool;
  ownerUrl: string;
  close(): Promise<void>;
}

export async function startBootstrappedPostgres(): Promise<BootstrappedPostgres> {
  const db = await startPostgres();
  const superuser = new pg.Pool({ connectionString: db.adminUrl });
  await bootstrapDatabase(superuser, {
    ownerPassword: OWNER_PASSWORD,
    backupPassword: BACKUP_PASSWORD,
  });
  const ownerUrl = db.urlFor('newgate_owner', OWNER_PASSWORD);
  const owner = new pg.Pool({ connectionString: ownerUrl });
  return {
    db,
    superuser,
    owner,
    ownerUrl,
    close: async () => {
      await owner.end();
      await superuser.end();
      await db.stop();
    },
  };
}

export interface ModuleTestDatabase {
  env: BootstrappedPostgres;
  /** Base du module, ouverte avec son rôle ng_<module> (fermée par close()). */
  open(module: string): ModuleDatabase;
  /** Relais de l'outbox du module, avec son rôle ngr_<module> (fermé par close()). */
  openRelay(module: string): OutboxRelay;
  /** Connexion du rôle d'analyse `ngw_<module>` (D-89), fermée par close(). */
  openScan(module: string): pg.Pool;
  close(): Promise<void>;
}

export const modulePassword = (module: string): string => `dev-test-${module}-password`;
export const relayPassword = (module: string): string => `dev-test-relay-${module}-password`;
/** Mot de passe de `ngw_<module>`, le rôle d'analyse (D-89). */
export const scanPassword = (module: string): string => `dev-test-scan-${module}-password`;

/** Bootstrappe une base de test, puis provisionne et migre chaque module, dans l'ordre donné. */
export async function startModuleTestDatabase(opts: {
  modules: readonly { module: string; migrationsDir: string }[];
}): Promise<ModuleTestDatabase> {
  const env = await startBootstrappedPostgres();
  const opened = new Map<string, ModuleDatabase>();
  const relays: OutboxRelay[] = [];
  const scanners: pg.Pool[] = [];
  try {
    for (const { module, migrationsDir } of opts.modules) {
      await provisionModule(env.owner, {
        module,
        password: modulePassword(module),
        relayPassword: relayPassword(module),
        scanPassword: scanPassword(module),
      });
      await migrateModule(env.owner, { module, migrationsDir });
    }
  } catch (error) {
    await env.close();
    throw error;
  }
  const known = new Set(opts.modules.map((m) => m.module));
  return {
    env,
    open(module) {
      if (!known.has(module)) throw new Error(`module ${module} non préparé (unknown)`);
      let db = opened.get(module);
      if (db === undefined) {
        db = createModuleDatabase({
          module,
          connectionString: env.db.urlFor(moduleRole(module), modulePassword(module)),
          // Les tests de concurrence font la queue devant le pool : sur une machine lente, les 5 s
          // de production feraient échouer le dernier arrivé au lieu de mesurer le résultat.
          connectionTimeoutMillis: 60_000,
        });
        opened.set(module, db);
      }
      return db;
    },
    openRelay(module) {
      if (!known.has(module)) throw new Error(`module ${module} non préparé (unknown)`);
      const relay = createOutboxRelay({
        module,
        connectionString: env.db.urlFor(relayRole(module), relayPassword(module)),
      });
      relays.push(relay);
      return relay;
    },
    openScan(module) {
      if (!known.has(module)) throw new Error(`module ${module} non préparé (unknown)`);
      const pool = new pg.Pool({
        connectionString: env.db.urlFor(scanRole(module), scanPassword(module)),
        max: 2,
      });
      scanners.push(pool);
      return pool;
    },
    close: async () => {
      for (const pool of scanners) await pool.end();
      for (const relay of relays) await relay.close();
      for (const db of opened.values()) await db.close();
      await env.close();
    },
  };
}
