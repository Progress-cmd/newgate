// admin migrate : provisionne puis migre chaque module, en newgate_owner (jamais en superutilisateur).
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
    for (const { module, migrationsDir } of CORE_MIGRATIONS) {
      await provisionModule(owner, { module, ...opts.passwords(module) });
      const { applied } = await migrateModule(owner, { module, migrationsDir });
      done.push({ module, applied: [...applied] });
    }
  } finally {
    await owner.end();
  }
  return done;
}
