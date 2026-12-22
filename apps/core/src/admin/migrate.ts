// admin migrate : provisionne tous les modules, puis les migre, en newgate_owner (jamais en superutilisateur).
import { migrateModule, provisionModule } from '@newgate/platform';
import pg from 'pg';
import { CORE_MIGRATIONS } from '../modules.ts';

export async function migrateInstance(opts: {
  ownerUrl: string;
  passwords: (module: string) => {
    password: string;
    relayPassword: string;
    /** Rôle d'analyse `ngw_<module>` (D-89) ; absent : non créé (instance antérieure). */
    scanPassword?: string;
  };
}): Promise<{ module: string; applied: string[] }[]> {
  const owner = new pg.Pool({ connectionString: opts.ownerUrl, max: 1 });
  const done: { module: string; applied: string[] }[] = [];
  try {
    // Tous les modules sont provisionnés avant la première migration : le contrôle des invariants porte sur toute la
    // base, et refuserait les droits d'une version antérieure encore en place sur un module pas encore repris.
    for (const { module } of CORE_MIGRATIONS) {
      await provisionModule(owner, { module, ...opts.passwords(module) });
    }
    for (const { module, migrationsDir } of CORE_MIGRATIONS) {
      const { applied } = await migrateModule(owner, { module, migrationsDir });
      done.push({ module, applied: [...applied] });
    }
  } finally {
    await owner.end();
  }
  return done;
}
