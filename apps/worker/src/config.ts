import { loadDriveStorageConfig, type S3BlobStorageConfig } from '@newgate/module-drive';
import {
  type ConfigIssue,
  ConfigError,
  loadConfig,
  moduleDatabaseUrls,
  parseModuleList,
} from '@newgate/platform';
import { z } from 'zod';

/** Modules dont le worker peut relayer l'outbox (ordre des couches). */
export const WORKER_MODULE_NAMES: readonly string[] = [
  'tenancy',
  'identity',
  'authz',
  'drive',
  'mail',
];

/** Modules sans table ni outbox (D-58) : admis dans NEWGATE_MODULES, que core et le worker partagent, puis ignorés. */
export const MODULES_WITHOUT_OUTBOX: readonly string[] = ['calendar', 'contacts', 'email'];

export interface WorkerConfig {
  modules: string[];
  relayUrls: Record<string, string>;
  /** Stockage S3, exigé quand drive est activé (effacement des contenus, D-48). */
  storage: S3BlobStorageConfig | null;
  pollMs: number;
  logLevel: string;
}

const schema = z.object({
  NEWGATE_WORKER_POLL_MS: z.coerce.number().int().min(10).max(60_000).default(1000),
  NEWGATE_LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
});

/** Configuration du worker. Le relais n'appelle pas d'API de module : pas de contrainte de dépendance. */
export function loadWorkerConfig(
  env: Record<string, string | undefined> = process.env,
): WorkerConfig {
  const modules = parseModuleList(env.NEWGATE_MODULES, {
    available: [...WORKER_MODULE_NAMES, ...MODULES_WITHOUT_OUTBOX],
    requires: {},
    fallback: WORKER_MODULE_NAMES,
  }).filter((m) => !MODULES_WITHOUT_OUTBOX.includes(m));
  // Toutes les erreurs de configuration d'un coup, plutôt qu'une par démarrage.
  const issues: ConfigIssue[] = [];
  const attempt = <T>(read: () => T): T | null => {
    try {
      return read();
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      issues.push(...error.issues);
      return null;
    }
  };
  const base = attempt(() => loadConfig(schema, env));
  const relayUrls = attempt(() => moduleDatabaseUrls(env, modules, 'NEWGATE_RELAY_DATABASE_URL'));
  const storage = modules.includes('drive') ? attempt(() => loadDriveStorageConfig(env)) : null;
  if (base === null || relayUrls === null || issues.length > 0) throw new ConfigError(issues);
  return {
    modules,
    relayUrls,
    storage,
    pollMs: base.NEWGATE_WORKER_POLL_MS,
    logLevel: base.NEWGATE_LOG_LEVEL,
  };
}
