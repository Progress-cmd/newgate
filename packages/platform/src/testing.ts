// Aides de test (@newgate/platform/testing), réservées aux tests : Postgres réel via Testcontainers,
// bootstrappé comme en production, puis modules provisionnés et migrés.
import { startPostgres, type TestPostgres } from '@newgate/testing';
import pg from 'pg';
import { bootstrapDatabase } from './db/bootstrap.ts';
import { migrateModule } from './db/migrate.ts';
import { createModuleDatabase, type ModuleDatabase } from './db/module-database.ts';
import { moduleRole } from './db/identifiers.ts';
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
  close(): Promise<void>;
}

export const modulePassword = (module: string): string => `dev-test-${module}-password`;

/** Bootstrappe une base de test, puis provisionne et migre chaque module, dans l'ordre donné. */
export async function startModuleTestDatabase(opts: {
  modules: readonly { module: string; migrationsDir: string }[];
}): Promise<ModuleTestDatabase> {
  const env = await startBootstrappedPostgres();
  const opened = new Map<string, ModuleDatabase>();
  try {
    for (const { module, migrationsDir } of opts.modules) {
      await provisionModule(env.owner, { module, password: modulePassword(module) });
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
        });
        opened.set(module, db);
      }
      return db;
    },
    close: async () => {
      for (const db of opened.values()) await db.close();
      await env.close();
    },
  };
}
