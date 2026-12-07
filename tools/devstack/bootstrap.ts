// pnpm db:bootstrap : prépare la base de la pile de développement (idempotent).
// Seule commande qui utilise le superutilisateur Postgres.
import { bootstrapDatabase } from '@newgate/platform';
import pg from 'pg';
import { dev, postgresUrl } from './dev-env.ts';

const superuser = new pg.Pool({
  connectionString: postgresUrl(dev.postgres.superuser, dev.postgres.superuserPassword),
  max: 1,
});
try {
  await bootstrapDatabase(superuser, {
    ownerPassword: dev.postgres.ownerPassword,
    backupPassword: dev.postgres.backupPassword,
  });
  console.log('✓ base newgate prête (newgate_owner, newgate_backup)');
} finally {
  await superuser.end();
}
