// Aide de test interne (non exportée par index.ts) : Postgres réel, déjà bootstrappé.
import { startPostgres, type TestPostgres } from '@newgate/testing';
import pg from 'pg';
import { bootstrapDatabase } from './bootstrap.ts';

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
