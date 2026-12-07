import { loadConfig, moduleDatabaseUrls, parseModuleList } from '@newgate/platform';
import { z } from 'zod';

/** Modules dont le worker peut relayer l'outbox (ordre des couches). */
export const WORKER_MODULE_NAMES: readonly string[] = ['tenancy', 'identity', 'authz'];

export interface WorkerConfig {
  modules: string[];
  relayUrls: Record<string, string>;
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
    available: WORKER_MODULE_NAMES,
    requires: {},
    fallback: WORKER_MODULE_NAMES,
  });
  const base = loadConfig(schema, env);
  return {
    modules,
    relayUrls: moduleDatabaseUrls(env, modules, 'NEWGATE_RELAY_DATABASE_URL'),
    pollMs: base.NEWGATE_WORKER_POLL_MS,
    logLevel: base.NEWGATE_LOG_LEVEL,
  };
}
