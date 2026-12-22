// pnpm db:migrate : provisionne et migre les modules du socle sur la base de développement (idempotent).
// Exécuté en newgate_owner, jamais en superutilisateur.
import { migrateModule, provisionModule } from '@newgate/platform';
import pg from 'pg';
import { dev, modulePasswords, postgresUrl } from './dev-env.ts';
import { CORE_MODULES } from './modules.ts';

const owner = new pg.Pool({
  connectionString: postgresUrl('newgate_owner', dev.postgres.ownerPassword),
  max: 1,
});
try {
  // Tous les modules d'abord : le contrôle des invariants porte sur toute la base (voir `migrateInstance`).
  for (const { module } of CORE_MODULES) {
    await provisionModule(owner, { module, ...modulePasswords(module) });
  }
  for (const { module, migrationsDir } of CORE_MODULES) {
    const { applied } = await migrateModule(owner, { module, migrationsDir });
    console.log(
      `✓ ${module} : ${applied.length === 0 ? 'à jour' : `migrations appliquées ${applied.join(', ')}`}`,
    );
  }
} finally {
  await owner.end();
}
